//! The session layer against a scripted radio.
//!
//! `mobile-app.md` §4 calls this layer the app's actual core and notes it has
//! no counterpart to copy. `app-path-design.md` §8.2 also says the scenario
//! worth testing is not testable off a board — that was true of *three robots
//! in a room*, and it is not true of a link that drops, which is the thing this
//! layer exists for. `blec` 0.14 ships a mock backend that drops one on demand,
//! so the interesting cases are ordinary tests.
//!
//! **Run with `cargo test --features mock`.** Without it the mock backend is
//! not compiled and neither is this module.
//!
//! One global world and one global handler, so these take turns behind
//! [`SERIAL`] and reset between them.
//!
//! **Every test runs on a paused clock**, which is what keeps the suite worth
//! running. Nothing here is waiting on time passing for its own sake: a scan
//! budget is four seconds, a call's budget is fifteen, and a test that wants
//! to know what happens *after* one of those should not spend it. `tokio`
//! advances a paused clock only when every task is idle, so the waiting
//! collapses and the ordering under test does not change.

use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use btleplug::api::CharPropFlags;
use duck_ble::gatt::{RPC_UUID, SERVICE_UUID};
use duck_ipc_proto::{Call, NetConnectParams};
use serde_json::{json, Value};
use tauri_plugin_blec::mock::{DeviceHandle, DeviceSpec, MockWorld, Op, ServiceSpec};

use super::{Events, LinkState, Session, LINK_EVENT, NOTIFY_EVENT};

const ADDR: [u8; 6] = [0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0x01];

/// The world and the handler are process-global, so tests take turns.
///
/// `tokio`'s mutex rather than `std`'s, because the guard is held across every
/// await in a test body — which is exactly what an async-aware one is for, and
/// what clippy asks for under `-D warnings`.
static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn serial() -> tokio::sync::MutexGuard<'static, ()> {
    SERIAL.lock().await
}

/// Initialise the plugin's global handler exactly once.
///
/// `try_init` calls `tauri::async_runtime::block_on` internally, which panics
/// on a thread already inside a runtime — so it happens on a thread of its own.
fn handler() -> &'static tauri_plugin_blec::Handler {
    static ONCE: OnceLock<()> = OnceLock::new();
    ONCE.get_or_init(|| {
        std::thread::spawn(|| {
            // The plugin value is discarded: the side effect wanted here is the
            // global handler it sets up on the way.
            let _ = tauri_plugin_blec::try_init();
        })
        .join()
        .expect("plugin init panicked");
    });
    tauri_plugin_blec::get_handler().expect("handler not initialised")
}

/// Events, remembered rather than sent anywhere.
#[derive(Default)]
struct Recorder(Mutex<Vec<(String, Value)>>);

impl Events for Recorder {
    fn emit(&self, event: &str, payload: Value) {
        self.0.lock().unwrap().push((event.to_string(), payload));
    }
}

impl Recorder {
    fn states(&self) -> Vec<LinkState> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .filter(|(name, _)| name == LINK_EVENT)
            .filter_map(|(_, v)| serde_json::from_value(v.clone()).ok())
            .collect()
    }

    fn notifications(&self) -> Vec<Value> {
        self.0
            .lock()
            .unwrap()
            .iter()
            .filter(|(name, _)| name == NOTIFY_EVENT)
            .map(|(_, v)| v.clone())
            .collect()
    }
}

/// A robot advertising what ours advertises.
fn a_robot(world: &MockWorld) -> DeviceHandle {
    world.add_device(
        DeviceSpec::new(ADDR)
            .name("duck-c51b")
            .advertised_services(vec![SERVICE_UUID])
            // 192.168.1.50, the way `btd` broadcasts it (§8.2).
            .manufacturer_data(0xFFFF, vec![192, 168, 1, 50])
            .mtu(515)
            .service(ServiceSpec::new(SERVICE_UUID).characteristic(
                RPC_UUID,
                CharPropFlags::READ | CharPropFlags::WRITE | CharPropFlags::NOTIFY,
            )),
    )
}

/// Start from nothing: no devices, and **no link left over from the last
/// test**.
///
/// The handler is process-global and every test here uses the same mock
/// address, so a session that ended without disconnecting leaves the handler
/// attached to a device this function is about to delete. The next test then
/// connects "successfully" to a peripheral that no longer exists, subscribes
/// to nothing, and its first write goes nowhere — which surfaces as
/// `system.authenticate did not answer`, fifteen seconds later, in whichever
/// test happened to run second.
///
/// Sessions do not disconnect when dropped, and should not: a link outliving
/// the value that opened it is the normal case on a phone, where a screen is
/// rebuilt far more often than a robot goes away. So the cleaning belongs
/// here.
async fn reset(world: &MockWorld) {
    let _ = handler().disconnect().await;
    for device in world.devices() {
        world.remove_device(&device);
    }
}

/// A stand-in for `btd`: read what was written, answer it.
///
/// Deliberately *not* a stand-in for the daemons behind it. What is under test
/// is the session's behaviour around a transport, so this answers every method
/// the same shape and records what it was asked.
struct FakeRobot {
    device: DeviceHandle,
    seen: Arc<Mutex<Vec<String>>>,
    consumed: usize,
    buffer: Vec<u8>,
}

impl FakeRobot {
    fn new(device: DeviceHandle) -> Self {
        Self {
            device,
            seen: Arc::new(Mutex::new(Vec::new())),
            consumed: 0,
            buffer: Vec::new(),
        }
    }

    fn methods(&self) -> Arc<Mutex<Vec<String>>> {
        self.seen.clone()
    }

    /// Drain new writes and answer each complete line.
    ///
    /// `answer` returns the `result` for a method, or `None` to leave the call
    /// unanswered — which is how "the robot went quiet" is staged.
    fn pump(&mut self, answer: &dyn Fn(&str) -> Option<Value>) {
        for op in self.device.ops().into_iter().skip(self.consumed) {
            self.consumed += 1;
            let Op::Write(uuid, bytes, _) = op else {
                continue;
            };
            if uuid == RPC_UUID {
                self.buffer.extend_from_slice(&bytes);
            }
        }

        while let Some(at) = self.buffer.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.buffer.drain(..=at).collect();
            let Ok(request) = serde_json::from_slice::<Value>(&line) else {
                continue;
            };
            let method = request
                .get("method")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let id = request.get("id").cloned().unwrap_or(Value::Null);
            self.seen.lock().unwrap().push(method.clone());

            if let Some(result) = answer(&method) {
                self.reply(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
            }
        }
    }

    /// Send a line back, chunked the way the robot would.
    fn reply(&self, value: Value) {
        let mut line = serde_json::to_string(&value).unwrap();
        line.push('\n');
        for chunk in line.as_bytes().chunks(512) {
            self.device.notify(SERVICE_UUID, RPC_UUID, chunk.to_vec());
        }
    }
}

/// Drive the fake robot until a call finishes, so a test reads as one await.
async fn with_robot<T>(
    robot: &mut FakeRobot,
    answer: impl Fn(&str) -> Option<Value>,
    call: impl std::future::Future<Output = T>,
) -> T {
    tokio::pin!(call);
    loop {
        robot.pump(&answer);
        tokio::select! {
            out = &mut call => return out,
            () = tokio::time::sleep(Duration::from_millis(2)) => {}
        }
    }
}

/// A robot this app supports, answering everything it is asked.
///
/// `hello` gets a real answer rather than an empty object, because the session
/// requires one now: a robot that cannot introduce itself is refused, so a
/// fixture that shrugged at `hello` would be testing the refusal in every test
/// that did not mean to.
fn supported(method: &str) -> Option<Value> {
    Some(if method == "hello" {
        json!({ "api_version": super::MIN_API_VERSION, "daemon_version": "0.14.0" })
    } else {
        json!({})
    })
}

/// Answer anything, as a robot this app supports.
fn anything(method: &str) -> Option<Value> {
    supported(method)
}

/// Find the robot the way the app does, and return the address `bind` wants.
///
/// Scanning first rather than constructing an address: how a stack spells one
/// is its business, and the app never invents one either — a row in the picker
/// carries whatever the scan reported.
async fn discover() -> String {
    super::scan(handler())
        .await
        .expect("scan failed")
        .into_iter()
        .find(|d| d.name == "duck-c51b")
        .expect("the robot was not discovered")
        .address
}

#[tokio::test(start_paused = true)]
async fn an_advertisement_is_read_without_connecting() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let device = a_robot(world);

    let seen = super::scan(handler()).await.expect("scan failed");
    let robot = seen
        .iter()
        .find(|d| d.name == "duck-c51b")
        .expect("robot not in the scan");

    assert!(
        robot.serves_us,
        "the advertised service should be recognised"
    );
    // The whole point of §8.2: a list says where a robot lives before anything
    // costs a bond and a PIN.
    assert_eq!(robot.ipv4.as_deref(), Some("192.168.1.50"));
    assert_eq!(
        device.count_ops(&Op::Connect),
        0,
        "scanning must not connect"
    );
}

#[tokio::test(start_paused = true)]
async fn a_scan_for_an_address_stops_as_soon_as_it_answers() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let device = a_robot(world);
    let address = discover().await;

    // This is the launch path: the one question is whether the remembered robot
    // is in the room, and a robot that is there answers in a fraction of the
    // budget. Spending the whole sweep to learn what the first tick already
    // said is four seconds of a name the app could have shown.
    let started = tokio::time::Instant::now();
    let seen = super::scan_for(handler(), &address)
        .await
        .expect("scan failed");
    assert!(
        seen.iter().any(|d| d.address == address),
        "the robot it was asked about should be in the list"
    );
    assert!(
        started.elapsed() < Duration::from_millis(super::link::SCAN_MS),
        "a robot that answers should not cost the whole budget"
    );
    assert_eq!(
        device.count_ops(&Op::Connect),
        0,
        "asking whether a robot is there must not connect to it"
    );
}

#[tokio::test(start_paused = true)]
async fn a_remembered_address_nothing_answers_at_is_not_found() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    // Something *is* answering — just not the robot being asked about, which is
    // the shelf-of-three case and the address-has-moved case both.
    let _another = a_robot(world);

    let missing = "AA:BB:CC:DD:EE:99";
    let seen = super::scan_for(handler(), missing)
        .await
        .expect("scan failed");

    assert!(
        !seen.iter().any(|d| d.address == missing),
        "nothing answered there, and the answer is no"
    );
    // The sweep still reports everything it heard, so the screen this sends the
    // user to already has a list rather than a second wait.
    assert!(seen.iter().any(|d| d.name == "duck-c51b"));
}

#[tokio::test(start_paused = true)]
async fn the_first_call_authenticates_before_it_asks_anything() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));
    let methods = robot.methods();

    let events = Arc::new(Recorder::default());
    let session = Session::new(handler(), events.clone());
    session.bind(&discover().await).await;

    let out = with_robot(&mut robot, anything, session.call(&Call::NetStatus)).await;
    assert!(out.is_ok(), "call failed: {out:?}");

    // **The order is the assertion.** §3.2 discards the session with the peer,
    // so anything asked before the PIN would be refused — including `hello`,
    // which is why the greeting comes second despite being the introduction.
    assert_eq!(
        *methods.lock().unwrap(),
        vec!["system.authenticate", "hello", "net.status"]
    );
    assert_eq!(events.states(), vec![LinkState::Connecting, LinkState::Up]);
}

#[tokio::test(start_paused = true)]
async fn a_dropped_link_reconnects_and_authenticates_again() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));
    let methods = robot.methods();

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await).await;

    let first = with_robot(&mut robot, anything, session.call(&Call::NetStatus)).await;
    assert!(first.is_ok());

    // iOS tears the GATT link down when the app is backgrounded, and an update
    // restarts `btd` five seconds after its reply (§4). This is both.
    assert!(robot.device.drop_link(), "the link should have been up");

    let second = with_robot(&mut robot, anything, session.call(&Call::NetStatus)).await;
    assert!(second.is_ok(), "the session did not recover: {second:?}");

    // **Re-authenticated without anybody asking**, which is the property. One
    // `system.authenticate` for two `net.status` would mean every screen has to
    // know about reconnects, and the point of this layer is that none does.
    let asked = methods.lock().unwrap().clone();
    assert_eq!(
        asked.iter().filter(|m| *m == "system.authenticate").count(),
        2
    );
    assert_eq!(asked.last().map(String::as_str), Some("net.status"));

    // The doomed attempt between them is expected and worth naming: the write
    // goes out before anything notices the link is gone, which is what makes it
    // a link error rather than a timeout, and is why the retry is instant
    // rather than a budget long.
    assert!(asked.len() >= 4);
}

#[tokio::test(start_paused = true)]
async fn a_silent_call_times_out_and_is_not_retried() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));
    let methods = robot.methods();

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await).await;

    // The robot authenticates and then says nothing, so the call times out
    // rather than failing at the link.
    let answer = |method: &str| -> Option<Value> {
        (method != "net.connect")
            .then(|| supported(method))
            .flatten()
    };
    let call = Call::NetConnect(NetConnectParams {
        ssid: "x".into(),
        psk: Some("y".into()),
    });
    let out = with_robot(&mut robot, answer, session.call(&call)).await;
    assert!(out.is_err(), "silence should not read as success");

    // Asked once. A retry would have produced the same silence and hidden it
    // behind twice the wait — a timeout is an answer about the robot, not about
    // the link.
    assert_eq!(
        methods
            .lock()
            .unwrap()
            .iter()
            .filter(|m| *m == "net.connect")
            .count(),
        1
    );
}

#[tokio::test(start_paused = true)]
async fn an_id_less_line_is_a_notification_and_never_a_reply() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));

    let events = Arc::new(Recorder::default());
    let session = Session::new(handler(), events.clone());
    session.bind(&discover().await).await;

    let answer = |method: &str| -> Option<Value> {
        if method == "net.status" {
            Some(json!({ "state": "connected" }))
        } else {
            supported(method)
        }
    };

    let call = session.call(&Call::NetStatus);
    tokio::pin!(call);

    // An `update.progress` arriving while a call is outstanding. `btd` forwards
    // whatever a socket emits without parsing it (§3), so this is ordinary
    // rather than exotic.
    // Injected only once the session has subscribed — before that there is
    // nobody to notify, and the line would be dropped by the radio rather than
    // by anything under test. `system.authenticate` going out is the signal.
    let mut injected = false;
    let out = loop {
        robot.pump(&answer);
        if !injected && !robot.methods().lock().unwrap().is_empty() {
            injected = true;
            robot.reply(json!({
                "jsonrpc": "2.0",
                "method": "update.progress",
                "params": { "pct": 10 },
            }));
        }
        tokio::select! {
            out = &mut call => break out,
            () = tokio::time::sleep(Duration::from_millis(2)) => {}
        }
    };

    // The call got its own reply rather than the notification, which is what
    // correlating on ids buys and what arrival order would have lost.
    let result = out.expect("the call should have succeeded");
    assert_eq!(
        result.get("result").and_then(|r| r.get("state")),
        Some(&json!("connected"))
    );
    assert_eq!(
        events.notifications().len(),
        1,
        "the id-less line should have been an event"
    );
}

#[tokio::test(start_paused = true)]
async fn a_subscription_is_remade_after_the_reconnect_it_causes() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));
    let methods = robot.methods();

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await).await;

    // `update.subscribe` holds its connection and answers nothing — the Stream
    // lane (`app-path-design.md` §3.5). Waiting for a reply by id would time
    // out against a robot behaving correctly.
    let answer = |method: &str| -> Option<Value> {
        (method != "update.subscribe")
            .then(|| supported(method))
            .flatten()
    };

    let watched = with_robot(&mut robot, answer, session.watch(&Call::Subscribe)).await;
    assert!(watched.is_ok(), "subscribe failed: {watched:?}");

    // **This is what an update does to its own connection.** `btd` restarts
    // about five seconds after the apply's reply goes out, so the link dies
    // under the screen that is watching the progress.
    assert!(robot.device.drop_link(), "the link should have been up");

    let after = with_robot(&mut robot, answer, session.call(&Call::NetStatus)).await;
    assert!(after.is_ok(), "the session did not recover: {after:?}");

    // Asked for again without the screen knowing. `updaterd` replays the latest
    // progress to a new subscriber, so this is genuinely all it takes for the
    // progress bar to resume rather than stop silently at whatever it reached.
    let asked = methods.lock().unwrap().clone();
    assert_eq!(asked.iter().filter(|m| *m == "update.subscribe").count(), 2);

    // And re-made *after* the PIN, not before: §3.2 discards the session with
    // the peer, so a subscription sent first would be refused.
    let second_auth = asked
        .iter()
        .enumerate()
        .filter(|(_, m)| *m == "system.authenticate")
        .nth(1)
        .map(|(i, _)| i)
        .expect("expected a second authentication");
    let second_watch = asked
        .iter()
        .enumerate()
        .filter(|(_, m)| *m == "update.subscribe")
        .nth(1)
        .map(|(i, _)| i)
        .expect("expected a second subscribe");
    assert!(second_watch > second_auth);
}

#[tokio::test(start_paused = true)]
async fn unwatching_stops_it_coming_back() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));
    let methods = robot.methods();

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await).await;

    let answer = |method: &str| -> Option<Value> {
        (method != "update.subscribe")
            .then(|| supported(method))
            .flatten()
    };
    let _ = with_robot(&mut robot, answer, session.watch(&Call::Subscribe)).await;
    session.unwatch(&Call::Subscribe);

    assert!(robot.device.drop_link());
    let after = with_robot(&mut robot, answer, session.call(&Call::NetStatus)).await;
    assert!(after.is_ok());

    // A screen that has gone away does not get its subscription resurrected on
    // its behalf — the robot would send progress nobody is rendering.
    assert_eq!(
        methods
            .lock()
            .unwrap()
            .iter()
            .filter(|m| *m == "update.subscribe")
            .count(),
        1
    );
}

#[tokio::test(start_paused = true)]
async fn a_robot_that_will_not_say_hello_is_refused() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await).await;

    // A robot too old to know `hello`. **This app does not serve those**, and
    // saying so here is the point: the alternative is every screen above
    // hedging about what an older robot might have sent, and a failure four
    // screens later from a method that does not exist.
    let answer = |method: &str| -> Option<Value> { (method != "hello").then(|| json!({})) };
    let out = with_robot(&mut robot, answer, session.call(&Call::NetStatus)).await;

    let refusal = out.expect_err("a robot that cannot introduce itself must not be served");
    assert!(refusal.contains("0.14"), "{refusal}");
    assert!(
        refusal.contains("duckctl"),
        "the way out has to be in the message: {refusal}"
    );
}

#[tokio::test(start_paused = true)]
async fn a_robot_below_the_floor_is_refused_by_its_own_version() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await).await;

    // It answers, and what it answers is too old.
    let answer = |method: &str| -> Option<Value> {
        Some(if method == "hello" {
            json!({ "api_version": 28, "daemon_version": "0.13.0" })
        } else {
            json!({})
        })
    };
    let out = with_robot(&mut robot, answer, session.call(&Call::NetStatus)).await;

    // **Named, not merely refused.** "This one speaks v28" is a sentence
    // somebody can act on; "it did not work" is not.
    let refusal = out.expect_err("v28 is below the floor");
    assert!(refusal.contains("v28"), "{refusal}");
    assert!(refusal.contains("0.14"), "{refusal}");

    // And the greeting is kept even though the robot was turned away, which is
    // what lets a screen show what it found rather than only that it stopped.
    assert_eq!(session.greeting().map(|g| g.api_version), Some(28));
}

#[tokio::test(start_paused = true)]
async fn a_robot_at_or_above_the_floor_is_served() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await).await;

    // Newer than this build is fine and deliberately so: the protocol only
    // ever gains fields, and a client that refused what it did not recognise
    // would need updating in step with every robot.
    let answer = |method: &str| -> Option<Value> {
        Some(if method == "hello" {
            json!({ "api_version": 99, "daemon_version": "9.9.9" })
        } else {
            json!({})
        })
    };
    let out = with_robot(&mut robot, answer, session.call(&Call::NetStatus)).await;
    assert!(out.is_ok(), "a newer robot must still be served: {out:?}");
}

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
use duck_auth::wire::{Frame, MAX_CLIENT_LINE, MAX_ROBOT_LINE};
use duck_auth::{RobotConfirm, Session as RobotSession};
use duck_ble::gatt::{RPC_UUID, SERVICE_UUID};
use duck_ipc_proto::{Call, NetConnectParams};
use serde_json::{json, Value};
use tauri_plugin_blec::mock::{
    DeviceHandle, DeviceSpec, FailKind, MockWorld, Op, OpBehaviour, ServiceSpec,
};

use super::{Events, LinkState, Session, LINK_EVENT, NOTIFY_EVENT};

const ADDR: [u8; 6] = [0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0x01];

/// The PIN [`FakeRobot`] accepts.
const PIN: &str = "424242";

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

            // The PIN is checked here rather than by `answer`, the way `btd`
            // checks it before anything reaches the daemons behind it.
            if method == "system.authenticate" {
                let pin = request.pointer("/params/pin").and_then(Value::as_str);
                let ok = pin == Some(PIN);
                let left = if ok { 3 } else { 2 };
                self.reply(json!({ "jsonrpc": "2.0", "id": id, "result":
                    { "authenticated": ok, "attempts_remaining": left } }));
                continue;
            }
            match answer(&method) {
                // A refusal, staged with [`refusal`].
                Some(Value::Object(o)) if o.contains_key(REFUSAL) => {
                    self.reply(json!({ "jsonrpc": "2.0", "id": id, "error": o[REFUSAL] }));
                }
                Some(result) => {
                    self.reply(json!({ "jsonrpc": "2.0", "id": id, "result": result }));
                }
                None => {}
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

/// Marks an `answer` as an error reply rather than a result.
const REFUSAL: &str = "__refusal";

/// An `answer` that the fake robot sends back as a JSON-RPC error.
fn refusal(code: i32, message: &str) -> Value {
    json!({ REFUSAL: { "code": code, "message": message } })
}

/// A robot this app supports, answering everything it is asked.
///
/// `hello` gets a real answer rather than an empty object, because the session
/// requires one now: a robot that cannot introduce itself is refused, so a
/// fixture that shrugged at `hello` would be testing the refusal in every test
/// that did not mean to.
fn supported(method: &str) -> Option<Value> {
    Some(if method == "hello" {
        json!({ "api_version": super::MIN_API_VERSION, "daemon_version": "0.18.5" })
    } else {
        json!({})
    })
}

/// Answer anything, as a robot this app supports.
fn anything(method: &str) -> Option<Value> {
    supported(method)
}

struct SecureFakeRobot {
    device: DeviceHandle,
    consumed: usize,
    buffer: Vec<u8>,
    pending: Option<RobotConfirm>,
    session: Option<RobotSession>,
    methods: Vec<String>,
}

impl SecureFakeRobot {
    fn new(device: DeviceHandle) -> Self {
        Self {
            device,
            consumed: 0,
            buffer: Vec::new(),
            pending: None,
            session: None,
            methods: Vec::new(),
        }
    }

    fn notify(&self, frame: Frame) {
        let mut line = frame.encode(MAX_ROBOT_LINE).unwrap();
        line.push('\n');
        for chunk in line.as_bytes().chunks(512) {
            self.device.notify(SERVICE_UUID, RPC_UUID, chunk.to_vec());
        }
    }

    fn pump(&mut self) {
        for op in self.device.ops().into_iter().skip(self.consumed) {
            self.consumed += 1;
            if let Op::Write(uuid, bytes, _) = op {
                if uuid == RPC_UUID {
                    self.buffer.extend_from_slice(&bytes);
                }
            }
        }
        while let Some(at) = self.buffer.iter().position(|b| *b == b'\n') {
            let line = self.buffer.drain(..=at).collect::<Vec<_>>();
            let line = std::str::from_utf8(&line[..line.len() - 1]).unwrap();
            match Frame::decode(line, MAX_CLIENT_LINE).unwrap() {
                Frame::Start(first) => {
                    let Ok((pending, reply)) =
                        RobotConfirm::respond(&[0x71; 32], "test-duck", &first)
                    else {
                        continue;
                    };
                    self.pending = Some(pending);
                    self.notify(Frame::Challenge(reply));
                }
                Frame::Confirm(proof) => {
                    let (session, reply) = self.pending.take().unwrap().receive(&proof).unwrap();
                    self.session = Some(session);
                    self.notify(Frame::Ready(reply));
                }
                Frame::Data(ciphertext) => {
                    let session = self.session.as_mut().unwrap();
                    let plain = session.open(&ciphertext).unwrap();
                    let request: Value = serde_json::from_slice(&plain).unwrap();
                    let method = request["method"].as_str().unwrap().to_owned();
                    self.methods.push(method.clone());
                    let result = supported(&method).unwrap();
                    let reply = json!({"jsonrpc":"2.0", "id":request["id"], "result":result});
                    let ciphertext = session
                        .seal(serde_json::to_string(&reply).unwrap().as_bytes())
                        .unwrap();
                    self.notify(Frame::Data(ciphertext));
                }
                _ => panic!("unexpected frame"),
            }
        }
    }
}

#[tokio::test(start_paused = true)]
async fn secure_setup_code_authenticates_before_rpc_and_is_not_remembered_as_pin() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = SecureFakeRobot::new(a_robot(world));
    let session = Session::new(handler(), Arc::new(Recorder::default()));
    let code = format!("md1:test-duck:{}", "71".repeat(32));
    session.bind(&discover().await, Some(code)).await;
    assert_eq!(session.pin(), None);
    let wifi = Call::NetConnect(NetConnectParams {
        ssid: "test-network".into(),
        psk: Some("private-wifi-password".into()),
    });
    let call = session.call(&wifi);
    tokio::pin!(call);
    let result = loop {
        robot.pump();
        tokio::select! {
            result = &mut call => break result,
            () = tokio::time::sleep(Duration::from_millis(2)) => {}
        }
    };
    assert!(result.is_ok(), "{result:?}");
    assert_eq!(robot.methods, vec!["hello", "net.connect"]);
    let written = robot
        .device
        .ops()
        .into_iter()
        .filter_map(|op| match op {
            Op::Write(_, bytes, _) => Some(bytes),
            _ => None,
        })
        .flatten()
        .collect::<Vec<_>>();
    assert!(!written
        .windows(b"private-wifi-password".len())
        .any(|w| w == b"private-wifi-password"));

    // A backgrounded iPhone can drop BLE while LAN remains available. The next media
    // connection must still use Noise, never the legacy plaintext signalling port.
    session.tear_down().await;
    assert_eq!(
        session.media_credential(),
        Some(("test-duck".into(), [0x71; 32]))
    );
    session.unbind().await;
    assert!(session.media_credential().is_none());
}

#[tokio::test(start_paused = true)]
async fn a_wrong_secure_key_unsubscribes_before_retrying_with_the_correct_key() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = SecureFakeRobot::new(a_robot(world));
    let session = Session::new(handler(), Arc::new(Recorder::default()));
    let address = discover().await;
    session
        .bind(&address, Some(format!("md1:test-duck:{}", "72".repeat(32))))
        .await;
    let call = session.call(&Call::SystemInfo);
    tokio::pin!(call);
    let rejected = loop {
        robot.pump();
        tokio::select! {
            result = &mut call => break result,
            () = tokio::time::sleep(Duration::from_millis(2)) => {}
        }
    };
    assert!(rejected.is_err());
    assert!(robot.methods.is_empty(), "wrong key must not reach an RPC");
    let ops = robot.device.ops();
    let unsubscribed = ops
        .iter()
        .position(|op| *op == Op::Unsubscribe(RPC_UUID))
        .unwrap();
    let disconnected = ops.iter().position(|op| *op == Op::Disconnect).unwrap();
    assert!(
        unsubscribed < disconnected,
        "reset CCC before disconnecting the GATT client"
    );

    session
        .bind(&address, Some(format!("md1:test-duck:{}", "71".repeat(32))))
        .await;
    let call = session.call(&Call::SystemInfo);
    tokio::pin!(call);
    let recovered = loop {
        robot.pump();
        tokio::select! {
            result = &mut call => break result,
            () = tokio::time::sleep(Duration::from_millis(2)) => {}
        }
    };
    assert!(recovered.is_ok(), "{recovered:?}");
    assert_eq!(robot.methods, vec!["hello", "system.info"]);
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
        .seen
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

    let seen = super::scan(handler()).await.expect("scan failed").seen;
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
async fn the_first_call_authenticates_before_it_asks_anything() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));
    let methods = robot.methods();

    let events = Arc::new(Recorder::default());
    let session = Session::new(handler(), events.clone());
    session.bind(&discover().await, Some(PIN.into())).await;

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
    session.bind(&discover().await, Some(PIN.into())).await;

    let first = with_robot(&mut robot, anything, session.call(&Call::NetStatus)).await;
    assert!(first.is_ok());

    // iOS tears the GATT link down when the app is backgrounded, and an OS
    // update reboots the robot under the screen that started it. This is both.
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

/// Android can hand back a link whose service list is empty for its whole life,
/// so subscribing fails. Retrying on that link fails again: hang up first.
#[tokio::test(start_paused = true)]
async fn a_failed_subscribe_hangs_up_and_the_retry_gets_a_fresh_link() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));
    robot
        .device
        .set_subscribe_behaviour(OpBehaviour::Fail(FailKind::NotSupported));

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await, Some(PIN.into())).await;
    let call = session.call(&Call::NetStatus);
    tokio::pin!(call);
    let out = loop {
        robot.pump(&anything);
        // Only the first link is broken.
        if robot.device.count_ops(&Op::Subscribe(RPC_UUID)) > 0 {
            robot.device.set_subscribe_behaviour(OpBehaviour::Ok);
        }
        tokio::select! {
            out = &mut call => break out,
            () = tokio::time::sleep(Duration::from_millis(2)) => {}
        }
    };
    assert!(out.is_ok(), "the retry did not recover: {out:?}");

    let ops = robot.device.ops();
    let subscribes: Vec<usize> = ops
        .iter()
        .enumerate()
        .filter(|(_, op)| **op == Op::Subscribe(RPC_UUID))
        .map(|(i, _)| i)
        .collect();
    assert_eq!(subscribes.len(), 2, "{ops:?}");
    assert!(
        ops[subscribes[0]..subscribes[1]].contains(&Op::Disconnect),
        "hang up between the failed subscribe and the retry: {ops:?}"
    );
    // The hang-up's drop callback must not mark the new link as dropped.
    assert!(session.is_ready().await);
}

#[tokio::test(start_paused = true)]
async fn a_silent_call_times_out_and_is_not_retried() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));
    let methods = robot.methods();

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await, Some(PIN.into())).await;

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
    session.bind(&discover().await, Some(PIN.into())).await;

    let answer = |method: &str| -> Option<Value> {
        if method == "net.status" {
            Some(json!({ "state": "connected" }))
        } else {
            supported(method)
        }
    };

    let call = session.call(&Call::NetStatus);
    tokio::pin!(call);

    // A `robot.state` line arriving while a call is outstanding. `btd` forwards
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
                "method": "robot.state",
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
async fn a_robot_that_will_not_say_hello_is_refused() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await, Some(PIN.into())).await;

    // A robot too old to know `hello`. **This app does not serve those**, and
    // saying so here is the point: the alternative is every screen above
    // hedging about what an older robot might have sent, and a failure four
    // screens later from a method that does not exist.
    let answer = |method: &str| -> Option<Value> {
        Some(if method == "hello" {
            refusal(duck_ipc_proto::code::METHOD_NOT_FOUND, "method not found")
        } else {
            json!({})
        })
    };
    let out = with_robot(&mut robot, answer, session.call(&Call::NetStatus)).await;

    let refusal = out.expect_err("a robot that cannot introduce itself must not be served");
    assert!(refusal.contains("0.18.5"), "{refusal}");
    assert!(
        refusal.contains("duckctl"),
        "the way out has to be in the message: {refusal}"
    );
}

/// **A greeting that goes unanswered is not a robot that is too old.** Every
/// daemon answers `hello`, so silence is the radio or a busy robot — and
/// calling it "too old" sent people to update a duck that was up to date.
#[tokio::test(start_paused = true)]
async fn a_greeting_that_times_out_is_not_called_too_old() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await, Some(PIN.into())).await;

    let answer = |method: &str| -> Option<Value> { (method != "hello").then(|| json!({})) };
    let out = with_robot(&mut robot, answer, session.call(&Call::NetStatus)).await;

    let error = out.expect_err("no greeting, no service");
    assert!(!error.contains("too old"), "{error}");
    assert!(
        error.contains("hello"),
        "say which call went quiet: {error}"
    );
}

/// Any refusal but `METHOD_NOT_FOUND` is the robot's to explain.
#[tokio::test(start_paused = true)]
async fn a_greeting_refused_for_another_reason_says_why() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await, Some(PIN.into())).await;

    let answer = |method: &str| -> Option<Value> {
        Some(if method == "hello" {
            refusal(duck_ipc_proto::code::INTERNAL_ERROR, "robotd is restarting")
        } else {
            json!({})
        })
    };
    let out = with_robot(&mut robot, answer, session.call(&Call::NetStatus)).await;

    let error = out.expect_err("a refused greeting is not served");
    assert!(!error.contains("too old"), "{error}");
    assert!(error.contains("robotd is restarting"), "{error}");
}

#[tokio::test(start_paused = true)]
async fn a_robot_below_the_floor_is_refused_by_its_own_version() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await, Some(PIN.into())).await;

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
    assert!(refusal.contains("0.18.5"), "{refusal}");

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
    session.bind(&discover().await, Some(PIN.into())).await;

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

/// No PIN, no radio: the screen is asked to get one before anything connects.
#[tokio::test(start_paused = true)]
async fn without_a_pin_nothing_connects() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let device = a_robot(world);
    let mut robot = FakeRobot::new(device.clone());

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await, None).await;

    let out = with_robot(&mut robot, anything, session.call(&Call::NetStatus)).await;
    assert_eq!(out.expect_err("no PIN, no call"), super::PIN_NEEDED);
    assert_eq!(device.count_ops(&Op::Connect), 0);
}

/// `btd` answers a wrong PIN with `authenticated: false`, not an error. That
/// has to be a refusal — and the PIN forgotten, so the next try asks again
/// rather than spending another of the three attempts on it.
#[tokio::test(start_paused = true)]
async fn a_wrong_pin_is_refused_and_forgotten() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));
    let methods = robot.methods();

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    let address = discover().await;
    session.bind(&address, Some("000000".into())).await;

    let out = with_robot(&mut robot, anything, session.call(&Call::NetStatus)).await;
    let refusal = out.expect_err("wrong PIN");
    assert!(refusal.starts_with(super::PIN_WRONG), "{refusal}");
    assert!(refusal.contains("2 more tries"), "{refusal}");
    assert_eq!(session.pin(), None);
    assert_eq!(*methods.lock().unwrap(), vec!["system.authenticate"]);

    // The right one, on the same robot, gets through.
    session.bind(&address, Some(PIN.into())).await;
    let out = with_robot(&mut robot, anything, session.call(&Call::NetStatus)).await;
    assert!(out.is_ok(), "the right PIN should open it: {out:?}");
    assert_eq!(session.pin().as_deref(), Some(PIN));
}

/// Two calls at once on a link that is not up — a screen that reads on
/// arrival and polls as well. One connect, one PIN, and both answered; not
/// the second sending its call before the first has authenticated.
#[tokio::test(start_paused = true)]
async fn concurrent_calls_open_the_link_once() {
    let _guard = serial().await;
    let world = MockWorld::global();
    reset(world).await;
    let mut robot = FakeRobot::new(a_robot(world));
    let methods = robot.methods();

    let session = Session::new(handler(), Arc::new(Recorder::default()));
    session.bind(&discover().await, Some(PIN.into())).await;

    let both = async {
        tokio::join!(
            session.call(&Call::NetStatus),
            session.call(&Call::RobotHealth)
        )
    };
    let (a, b) = with_robot(&mut robot, anything, both).await;
    assert!(a.is_ok(), "{a:?}");
    assert!(b.is_ok(), "{b:?}");

    let asked = methods.lock().unwrap().clone();
    assert_eq!(
        asked.iter().filter(|m| *m == "system.authenticate").count(),
        1,
        "{asked:?}"
    );
    // Neither call went out before the PIN and the greeting.
    assert_eq!(&asked[..2], ["system.authenticate", "hello"], "{asked:?}");
}

//! The session layer, which is the app's actual core.
//!
//! `mobile-app.md` §4: Reachy Mini's BLE code runs **once** — a wizard with a
//! terminal state, after which the LAN takes over. Duck's BLE is where the
//! robot's interface lives, for as long as the robot exists. So this is not a
//! wizard with a settings tab bolted on, and the difference lands here: every
//! screen has to tolerate the link dropping underneath it and coming back,
//! without saying so.
//!
//! Three things follow, and they are the whole of this file.
//!
//! **Reconnecting means re-authenticating.** `app-path-design.md` §3.2 has
//! `btd` discard the session when the central goes away, so a reconnecting
//! phone starts unauthenticated. A caller that had to know this would forget,
//! so [`Session::call`] does it.
//!
//! **A drop is expected, not a fault.** iOS tears the GATT link down when the
//! app is backgrounded, and an update restarts `btd` about five seconds after
//! its reply goes out (`restart-order.md` §1). Both look identical from here
//! and both are recovered the same way.
//!
//! **Calls are correlated by id, and notifications are not calls.** `btd`
//! forwards whatever a socket emits without parsing it (§3), so an
//! `update.progress` line arrives with no id while a reply to something else is
//! outstanding. Matching on arrival order would mix them up; matching on id
//! cannot. This is also why none of the Reachy Mini transport's stale-backlog
//! machinery is reachable here — theirs has no ids to match on.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use duck_ipc_proto::{
    AuthenticateParams, Call, HelloParams, HelloResult, Id, Lane, Request, API_VERSION,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter};
use tauri_plugin_blec::Handler;
use tokio::sync::{oneshot, Mutex as AsyncMutex};

use crate::link::{self, Link};

/// The factory PIN, public in the daemon repository and shared by every board.
///
/// Sent silently rather than typed. `mobile-app.md` §8 has the argument and it
/// turns on the PIN being worth nothing until there is a per-robot one to
/// print: a screen asking for a secret that protects nothing is friction in the
/// one flow where friction costs most. The moment there is a printed PIN, this
/// constant becomes a parameter and a screen appears above it.
const PIN: &str = "000000";

/// The oldest robot this app will talk to.
///
/// **v31 is robot 0.14**, and supporting nothing before it is a decision about
/// how much this app has to hedge. Every screen can then treat a field as
/// present, a method as routed and a reply as the shape the daemon defines,
/// rather than each one carrying its own guess about what an older robot might
/// have sent. One user, one robot, and the robot is updated from this app.
///
/// The cost is stated rather than hidden: a robot below this **cannot be
/// updated from the phone**, because the phone will not talk to it. `duckctl
/// update apply` reaches it over the same radio, and that is the way out.
const MIN_API_VERSION: u32 = 31;

/// What to say when a robot cannot introduce itself at all.
///
/// A robot too old to answer `hello` is far below the floor, so the version it
/// would have reported is not worth chasing.
const TOO_OLD: &str =
    "This robot is too old for this app, which needs robot 0.14 or newer. Update it with \
     `duckctl update apply` and try again.";

/// How long a call may take, **decided by the daemon's own lane table**.
///
/// One budget for everything was wrong, and wrong in the direction that looks
/// like a broken robot: `net.scan` is a radio sweep and took longer than a
/// lookup, so it reported "did not answer in time" against a robot that was
/// busy answering.
///
/// The fix is not a list of slow methods kept here — that is the drift this
/// whole app is arranged to avoid. `app-path-design.md` §3.5 already groups
/// every call by how long it holds a connection, `proto::Call::destination`
/// returns that lane, and the exhaustive match behind it means a new method
/// cannot be added without someone choosing one. So the client reads the
/// server's answer, and a method that becomes slow in the daemon gets a longer
/// budget here without anybody remembering.
fn budget(call: &Call) -> Duration {
    match call.destination().map(|(_, lane)| lane) {
        // A lookup. `duckctl` uses the same 15s.
        Some(Lane::Prompt) | None => Duration::from_secs(15),
        // The network, or a radio sweep.
        Some(Lane::Slow) => Duration::from_secs(60),
        // Changes the robot, and the budget has to outlast the robot's own
        // deadline rather than guess at it: `configd` polls NetworkManager for
        // up to 45s before it calls a join failed, so a client that gives up
        // sooner gives up before the robot has decided. An update is minutes.
        Some(Lane::Operation) => Duration::from_secs(180),
        // Never answers by design — it writes notifications until the peer goes
        // away. Nothing here calls one yet, and a budget is the wrong shape for
        // it if anything ever does.
        Some(Lane::Stream) => Duration::from_secs(15),
    }
}

/// What the webview is told about the link, so a screen can say "reconnecting"
/// rather than freezing.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LinkState {
    Down,
    Connecting,
    Up,
}

/// The event name the frontend listens on for [`LinkState`] changes.
pub const LINK_EVENT: &str = "link";

/// An id-less line from the robot — a subscription notification rather than a
/// reply. Forwarded to the webview verbatim under this event.
pub const NOTIFY_EVENT: &str = "robot-notification";

/// Somewhere to put an event.
///
/// A trait rather than an `AppHandle` because the session is the part of this
/// app worth testing hardest, and a reconnect test should not need a webview to
/// exist. `blec`'s mock backend can drop a link on demand; this is the other
/// half of being able to assert what happens next.
pub trait Events: Send + Sync + 'static {
    fn emit(&self, event: &str, payload: Value);
}

impl Events for AppHandle {
    fn emit(&self, event: &str, payload: Value) {
        let _ = Emitter::emit(self, event, payload);
    }
}

/// A robot the session is bound to, and the link to it if there is one.
pub struct Session {
    handler: &'static Handler,
    events: Arc<dyn Events>,
    /// The address this session is for. Set by [`Session::bind`] and kept
    /// across reconnects — it is what makes a drop recoverable without asking
    /// the user which robot they meant again.
    ///
    /// **Not the identity.** §8.2 is clear that the serial is the only handle
    /// surviving a rename and an address change, and that an address is a cache
    /// that dies with the adapter's. This is that cache; re-binding after a
    /// failed reconnect is the repair.
    target: Mutex<Option<String>>,
    /// The serial this session insists on, when it is resuming rather than
    /// obeying a tap.
    ///
    /// **The difference is consent.** Picking a robot from the list is somebody
    /// choosing whatever answers at that address. Reopening the app is not —
    /// it is a claim that the robot at the remembered address is still the one
    /// they meant, and a Bluetooth address that has moved to another board
    /// makes that claim false (`app-path-design.md` §8.6). Set on resume,
    /// cleared on a deliberate pick, and checked the first time the robot says
    /// who it is.
    expect_serial: Mutex<Option<String>>,
    /// What the robot said when it last introduced itself.
    ///
    /// Learned once per connection and kept, so a screen can show the release
    /// without another round trip and a version difference can be surfaced
    /// rather than discovered by a method failing.
    greeting: Mutex<Option<HelloResult>>,
    /// The live link. An async mutex because reconnecting is awaited under it,
    /// which is also what stops two concurrent calls both reconnecting.
    link: AsyncMutex<Option<Link>>,
    /// Held only for the duration of one line's chunks. Two interleaved writes
    /// would corrupt a request rather than fail it — `btd` reassembles by
    /// newline and has no way to tell whose bytes are whose.
    writing: AsyncMutex<()>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>,
    /// Calls that never answer and have to be re-made after every reconnect.
    ///
    /// **This is the update screen's whole problem.** An apply restarts `btd`
    /// about five seconds after its reply goes out (`restart-order.md` §1), so
    /// the link drops *during the operation the user is watching*. The session
    /// reconnects and re-authenticates by itself, but a subscription is state
    /// on the robot's side of a connection that no longer exists, and nothing
    /// would ever tell the screen that its progress had stopped arriving.
    ///
    /// `updaterd` keeps the latest progress per component and replays it to a
    /// new subscriber, so re-making the call is genuinely all that is needed —
    /// the screen picks up where it left off rather than from nothing.
    watching: Mutex<Vec<Call>>,
    next_id: AtomicU64,
    /// Set by the disconnect callback, read by the next call. A flag rather
    /// than a channel because there is exactly one consumer and it only ever
    /// asks "is what I have still good?".
    dropped: Arc<AtomicBool>,
}

impl Session {
    pub fn new(handler: &'static Handler, events: Arc<dyn Events>) -> Self {
        Self {
            handler,
            events,
            target: Mutex::new(None),
            expect_serial: Mutex::new(None),
            greeting: Mutex::new(None),
            link: AsyncMutex::new(None),
            writing: AsyncMutex::new(()),
            pending: Arc::new(Mutex::new(HashMap::new())),
            watching: Mutex::new(Vec::new()),
            next_id: AtomicU64::new(1),
            dropped: Arc::new(AtomicBool::new(false)),
        }
    }

    /// Resume a remembered robot: the address to try, and the serial it must
    /// turn out to be.
    pub async fn resume(&self, address: &str, serial: Option<String>) {
        self.bind(address).await;
        *self.expect_serial.lock().unwrap() = serial;
    }

    /// The serial this session is holding out for, if any.
    pub fn expected_serial(&self) -> Option<String> {
        self.expect_serial.lock().unwrap().clone()
    }

    /// Stop insisting — the robot has identified itself and matched.
    pub fn serial_confirmed(&self) {
        *self.expect_serial.lock().unwrap() = None;
    }

    /// Point the session at a robot. Does not connect: the first call does.
    pub async fn bind(&self, address: &str) {
        // A deliberate pick is consent to whatever answers there, so it clears
        // any expectation a resume had set.
        *self.expect_serial.lock().unwrap() = None;
        let previous = self.target.lock().unwrap().replace(address.to_string());
        if previous.as_deref() != Some(address) {
            // A different robot is a different session in every sense `btd`
            // cares about, so nothing from the old one may be reused.
            self.tear_down().await;
        }
    }

    pub fn bound_to(&self) -> Option<String> {
        self.target.lock().unwrap().clone()
    }

    /// What the robot said about itself on this connection, if it has.
    pub fn greeting(&self) -> Option<HelloResult> {
        self.greeting.lock().unwrap().clone()
    }

    /// The ATT MTU of the live link, for the diagnostics panel.
    pub async fn mtu(&self) -> Option<u16> {
        self.link.lock().await.as_ref().map(|l| l.mtu)
    }

    /// Start a subscription: write it, and expect no reply, ever.
    ///
    /// A `Stream` call holds its connection open and answers nothing
    /// (`app-path-design.md` §3.5), so waiting for one by id would time out
    /// against a robot doing exactly what it should. Notifications arrive on
    /// [`NOTIFY_EVENT`] like any other id-less line.
    ///
    /// Remembered, so a reconnect re-makes it. Idempotent: subscribing twice
    /// leaves one subscription, because the screen that wants one does not want
    /// to reason about how many times it has been mounted.
    pub async fn watch(&self, call: &Call) -> Result<(), String> {
        // **Connect first, then remember it.** The other order sends it twice
        // whenever this is the call that opens the link: `ensure_ready` replays
        // everything in `watching`, so a subscription registered a line earlier
        // goes out in the replay and again in the write below.
        self.ensure_ready().await.map_err(CallError::into_string)?;
        {
            let mut watching = self.watching.lock().unwrap();
            if !watching.contains(call) {
                watching.push(call.clone());
            }
        }
        self.write(call).await.map_err(CallError::into_string)
    }

    /// Stop re-making a subscription after reconnects.
    ///
    /// The robot's side ends with the connection; this is only about not
    /// resurrecting it. There is no `unsubscribe` to send and none is wanted —
    /// `btd` would have to parse replies to know what to send it on.
    pub fn unwatch(&self, call: &Call) {
        self.watching.lock().unwrap().retain(|c| c != call);
    }

    /// Make a call, connecting and authenticating if that is what it takes.
    ///
    /// **One transparent retry**, and only for a link that died rather than a
    /// call that was refused. A refusal is an answer: retrying it would turn
    /// one `PERMISSION_DENIED` into two and tell the user nothing new. A dead
    /// link is not an answer, and the whole point of this layer is that a
    /// screen never has to know one happened.
    pub async fn call(&self, call: &Call) -> Result<Value, String> {
        match self.call_once(call).await {
            Err(CallError::Link(_)) => {
                self.tear_down().await;
                self.call_once(call).await.map_err(CallError::into_string)
            }
            other => other.map_err(CallError::into_string),
        }
    }

    async fn call_once(&self, call: &Call) -> Result<Value, CallError> {
        self.ensure_ready().await?;
        self.request(call).await
    }

    /// Connected, subscribed and authenticated, or an error saying which part
    /// failed.
    async fn ensure_ready(&self) -> Result<(), CallError> {
        // Cheap path first: a live link that nothing has reported dead.
        if !self.dropped.load(Ordering::Acquire) && self.link.lock().await.is_some() {
            return Ok(());
        }

        let Some(address) = self.bound_to() else {
            return Err(CallError::Other("no robot selected".into()));
        };

        let mut guard = self.link.lock().await;
        // Another caller may have reconnected while we waited for the lock.
        if !self.dropped.swap(false, Ordering::AcqRel) && guard.is_some() {
            return Ok(());
        }
        *guard = None;
        self.emit_state(LinkState::Connecting);

        let (link, lines) = self.open(&address).await?;

        spawn_pump(
            lines,
            self.pending.clone(),
            self.events.clone(),
            self.dropped.clone(),
        );
        *guard = Some(link);
        drop(guard);

        // **Before anything else**, every time. §3.2 discards the session with
        // the peer, so a reconnecting phone is an unauthenticated one and a
        // caller that skipped this would get its own call refused instead.
        let auth = self
            .request(&Call::SystemAuthenticate(AuthenticateParams {
                pin: PIN.to_string(),
            }))
            .await?;
        if auth.get("error").is_some() {
            return Err(CallError::Other("the robot refused the PIN".into()));
        }

        // **Introduce ourselves, and require an answer.**
        //
        // This app supports robots from 0.14 onwards and nothing before, which
        // is what lets every screen above treat the protocol as a fixed thing
        // rather than a range. So the greeting is not optional: a robot that
        // will not answer it is a robot this build cannot make promises about,
        // and finding that out here is better than finding it out four screens
        // later from a method that does not exist.
        //
        // The handshake completes either way. The greeting is stored before
        // the check, so a robot that is too old can be *named* — "this one
        // speaks v28" is a sentence somebody can act on, where "it did not
        // work" is not.
        let greeting: HelloResult = match self
            .request(&Call::Hello(HelloParams {
                api_version: API_VERSION,
            }))
            .await
        {
            Ok(reply) => reply
                .get("result")
                .cloned()
                .and_then(|r| serde_json::from_value(r).ok())
                .ok_or_else(|| CallError::Other(TOO_OLD.to_string()))?,
            Err(_) => return Err(CallError::Other(TOO_OLD.to_string())),
        };
        let spoken = greeting.api_version;
        *self.greeting.lock().unwrap() = Some(greeting);

        if spoken < MIN_API_VERSION {
            return Err(CallError::Other(format!(
                "This robot speaks API v{spoken}, and this app needs v{MIN_API_VERSION} \
                 (robot 0.14) or newer. Update the robot and try again."
            )));
        }

        self.emit_state(LinkState::Up);

        // Re-made *after* authentication and before the caller's own request,
        // so a screen watching an update sees progress resume without having
        // noticed it stopped.
        let watching = self.watching.lock().unwrap().clone();
        for call in &watching {
            if let Err(e) = self.write(call).await {
                tracing_warn(&format!(
                    "could not restore {}: {}",
                    call.method(),
                    e.into_string()
                ));
            }
        }

        Ok(())
    }

    /// Open a link, scanning first if the radio does not know this address yet.
    ///
    /// **A connect is only possible to a peripheral the stack has seen.** The
    /// app scans before it picks a robot, so the first connect is fine — but the
    /// session outlives that scan, and a phone that has been backgrounded long
    /// enough can come back with the discovery cache emptied underneath it.
    /// Reconnecting then fails on a robot that is sitting right there.
    ///
    /// So a failed open is retried once behind a scan. That is the same shape
    /// as §3.3's advice and for a related reason: what a central will let you
    /// connect to is what it has recently heard, not what exists.
    async fn open(
        &self,
        address: &str,
    ) -> Result<(Link, tokio::sync::mpsc::UnboundedReceiver<String>), CallError> {
        match self.link_to(address).await {
            Ok(open) => Ok(open),
            Err(first) => {
                if link::scan(self.handler).await.is_err() {
                    return Err(CallError::Link(first));
                }
                self.link_to(address).await.map_err(CallError::Link)
            }
        }
    }

    async fn link_to(
        &self,
        address: &str,
    ) -> Result<(Link, tokio::sync::mpsc::UnboundedReceiver<String>), String> {
        let dropped = self.dropped.clone();
        Link::open(self.handler, address, move || {
            dropped.store(true, Ordering::Release);
        })
        .await
    }

    /// Write a request and do not wait for anything.
    async fn write(&self, call: &Call) -> Result<(), CallError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let line = serde_json::to_string(&Request::call(Id::Number(id), call))
            .map_err(|e| CallError::Other(e.to_string()))?;
        self.write_line(&line).await
    }

    /// Write one request and wait for the reply carrying its id.
    ///
    /// The line is built by `proto::Request::call`, which is what every other
    /// client of this API uses. Hand-assembling the envelope here would be the
    /// one place a method could be paired with another method's parameters —
    /// the drift `duck-ipc-proto` exists to prevent.
    async fn request(&self, call: &Call) -> Result<Value, CallError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);

        let line = serde_json::to_string(&Request::call(Id::Number(id), call))
            .map_err(|e| CallError::Other(e.to_string()))?;

        if let Err(e) = self.write_line(&line).await {
            self.pending.lock().unwrap().remove(&id);
            return Err(e);
        }

        match tokio::time::timeout(budget(call), rx).await {
            Ok(Ok(reply)) => Ok(reply),
            // The pump dropped the waiter, which it does when the line stream
            // ends — that is the link, not the call.
            Ok(Err(_)) => Err(CallError::Link("the link closed while waiting".into())),
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err(CallError::Other(format!(
                    "{} did not answer within {:?}",
                    call.method(),
                    budget(call)
                )))
            }
        }
    }

    /// Put one line on the wire, holding the write lock for its chunks only.
    async fn write_line(&self, line: &str) -> Result<(), CallError> {
        let _writing = self.writing.lock().await;
        let guard = self.link.lock().await;
        let Some(link) = guard.as_ref() else {
            return Err(CallError::Link("the link went away".into()));
        };
        link.write_line(line).await.map_err(CallError::Link)
    }

    /// Forget the link without touching which robot we are bound to.
    async fn tear_down(&self) {
        let mut guard = self.link.lock().await;
        let was_up = guard.is_some();
        if let Some(link) = guard.take() {
            link.close().await;
        }
        self.dropped.store(false, Ordering::Release);
        self.pending.lock().unwrap().clear();
        // Only if there was something to lose. A `Down` for a link that was
        // never up reads on screen as "you lost the robot" to someone who has
        // not connected to one yet.
        if was_up {
            self.emit_state(LinkState::Down);
        }
    }

    fn emit_state(&self, state: LinkState) {
        self.events.emit(
            LINK_EVENT,
            serde_json::to_value(state).unwrap_or(Value::Null),
        );
    }
}

/// Read lines until the link dies, handing each to whoever is waiting for it.
fn spawn_pump(
    mut lines: tokio::sync::mpsc::UnboundedReceiver<String>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>,
    events: Arc<dyn Events>,
    dropped: Arc<AtomicBool>,
) {
    tokio::spawn(async move {
        while let Some(line) = lines.recv().await {
            let Ok(value) = serde_json::from_str::<Value>(&line) else {
                // `btd` forwards bytes without parsing them, so a line this
                // client cannot read is the robot's business rather than a
                // reason to tear anything down.
                continue;
            };

            match value.get("id").and_then(Value::as_u64) {
                Some(id) => {
                    if let Some(waiter) = pending.lock().unwrap().remove(&id) {
                        let _ = waiter.send(value);
                    }
                    // An id nobody is waiting for is a reply to a call that
                    // timed out. Dropping it is right, and it cannot be
                    // mistaken for the next call's answer — which is the whole
                    // reason for correlating on ids (§3).
                }
                // Id-less: a subscription notification, `update.progress` being
                // the one that matters. Not a reply, so no waiter is resolved.
                None => {
                    events.emit(NOTIFY_EVENT, value);
                }
            }
        }
        // The stream ended, so the link is gone and every waiter is stuck.
        // Dropping the senders is what turns their wait into a link error
        // rather than a thirty-second timeout each.
        dropped.store(true, Ordering::Release);
        pending.lock().unwrap().clear();
    });
}

/// A failed call, split by whether retrying could possibly help.
enum CallError {
    /// The link died. Recoverable, and [`Session::call`] retries once.
    Link(String),
    /// Everything else — a refusal, a timeout, a malformed request. An answer
    /// of a kind, and retrying it would only produce the same one.
    Other(String),
}

impl CallError {
    fn into_string(self) -> String {
        match self {
            CallError::Link(e) | CallError::Other(e) => e,
        }
    }
}

/// Scan for robots. Needs no session — that is the point of it.
pub async fn scan(handler: &'static Handler) -> Result<Vec<link::Advertised>, String> {
    link::scan(handler).await
}

/// Scan only until `address` answers. Needs no session either: at launch there
/// is nothing to have a session *with* until this says the robot is there.
pub async fn scan_for(
    handler: &'static Handler,
    address: &str,
) -> Result<Vec<link::Advertised>, String> {
    link::scan_for(handler, address).await
}

#[cfg(all(test, feature = "mock"))]
#[path = "session/tests.rs"]
mod tests;

/// A warning the app has nowhere better to put yet.
///
/// The Rust side has no logging set up — a phone has no terminal to read it in,
/// and wiring one is its own decision. Until then this is honest about being a
/// placeholder rather than pretending a dropped error was handled.
fn tracing_warn(message: &str) {
    eprintln!("microduck: {message}");
}

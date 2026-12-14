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
//! app is backgrounded, and restarting a daemon or updating the OS takes `btd`
//! down with it. Both look identical from here and both are recovered the same
//! way.
//!
//! **Calls are correlated by id, and notifications are not calls.** `btd`
//! forwards whatever a socket emits without parsing it (§3), so a
//! subscription's line arrives with no id while a reply to something else is
//! outstanding. Matching on arrival order would mix them up; matching on id
//! cannot. This is also why none of the Reachy Mini transport's stale-backlog
//! machinery is reachable here — theirs has no ids to match on.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use duck_auth::wire::{Frame, MAX_CLIENT_CIPHERTEXT, MAX_CLIENT_LINE, MAX_ROBOT_LINE};
use duck_auth::{ClientStart, Session as SecureSession};
use duck_ipc_proto::{
    AuthenticateParams, Call, HelloParams, HelloResult, Id, Lane, Request, API_VERSION,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter};
use tauri_plugin_blec::Handler;
use tokio::sync::{oneshot, Mutex as AsyncMutex};

use crate::link::{self, Link};

/// What a call says when the session has no PIN for the robot it is bound
/// to. The screens match on these two sentences to ask for one, so they are
/// mirrored in `api.ts` — `tests/access-words.test.mjs` fails if the two drift.
///
/// **"Code", never "PIN".** A person is meant to know only the QR on the
/// duck's label; the six digits are its typed backup, and both are "the code"
/// to somebody holding the phone.
pub const PIN_NEEDED: &str = "This duck needs its code.";
/// What a call says when the robot refused the PIN it was given. The start of
/// the sentence: the rest says how many tries are left.
pub const PIN_WRONG: &str = "That code does not match this duck.";

#[derive(Clone, PartialEq, Eq)]
struct SecureCredential {
    robot_id: String,
    key: [u8; 32],
}

impl SecureCredential {
    /// `md1:<id>:<64 hex>`, or the whole line the robot's QR and ID EEPROM carry:
    /// its 18-digit label serial, `:`, then the code. The serial is dropped; the
    /// handshake binds only the id.
    fn parse(input: &str) -> Option<Self> {
        let input = match input.split_once(':') {
            Some((serial, rest))
                if serial.len() == 18 && serial.bytes().all(|b| b.is_ascii_digit()) =>
            {
                rest
            }
            _ => input,
        };
        let mut fields = input.split(':');
        if fields.next()? != "md1" {
            return None;
        }
        let robot_id = fields.next()?;
        let hex = fields.next()?;
        if fields.next().is_some()
            || robot_id.is_empty()
            || robot_id.len() > 128
            || !robot_id.is_ascii()
            || hex.len() != 64
        {
            return None;
        }
        let mut key = [0; 32];
        for (index, byte) in key.iter_mut().enumerate() {
            *byte = u8::from_str_radix(&hex[index * 2..index * 2 + 2], 16).ok()?;
        }
        Some(Self {
            robot_id: robot_id.into(),
            key,
        })
    }

    /// Back to the `md1:` form [`Self::parse`] reads, for the secret store.
    fn spelled(&self) -> String {
        let hex: String = self.key.iter().map(|byte| format!("{byte:02x}")).collect();
        format!("md1:{}:{hex}", self.robot_id)
    }
}

#[cfg(test)]
mod credential_tests {
    use super::SecureCredential;

    #[test]
    fn the_whole_qr_line_parses_to_the_same_credential_as_the_code() {
        let code = format!("md1:duck-ccf2:{}", "ab".repeat(32));
        let line = format!("202004743264300098:{code}");
        let from_line = SecureCredential::parse(&line).unwrap();
        assert!(from_line == SecureCredential::parse(&code).unwrap());
        assert_eq!(from_line.spelled(), code);
        // Only an 18-digit serial is a prefix; anything else is not a setup code.
        assert!(SecureCredential::parse(&format!("12345:{code}")).is_none());
        assert!(SecureCredential::parse(&format!("20200474326430009x:{code}")).is_none());
    }

    #[test]
    fn a_stored_code_parses_back_to_the_same_credential() {
        let typed = format!("md1:dvtay:{}", "aB".repeat(32));
        let credential = SecureCredential::parse(&typed).unwrap();
        let stored = credential.spelled();
        assert_eq!(stored, format!("md1:dvtay:{}", "ab".repeat(32)));
        assert!(SecureCredential::parse(&stored).unwrap() == credential);
    }
}

/// The whole of connecting, however `blec` spends it. Its own budget is per
/// step and per retry — three connects of twenty seconds, then a rescan and
/// three more — which adds up to minutes on a peripheral that will never
/// answer, such as the advertisement `btd` makes while busy. A robot in range
/// connects in a second or two.
const CONNECT_BUDGET: std::time::Duration = std::time::Duration::from_secs(25);

/// The oldest robot this app will talk to.
///
/// **v49 is robot 0.18.5**, and supporting nothing before it is a decision about
/// how much this app has to hedge. Every screen can then treat a field as
/// present, a method as routed and a reply as the shape the daemon defines,
/// rather than each one carrying its own guess about what an older robot might
/// have sent. `os.*`, which is how the phone updates a robot, is v46.
///
/// The cost is stated rather than hidden: a robot below this **cannot be
/// updated from the phone**, because the phone will not talk to it. `duckctl os
/// apply` reaches it over the same radio, and that is the way out.
const MIN_API_VERSION: u32 = 49;

/// What to say when a robot cannot introduce itself at all.
///
/// A robot too old to answer `hello` is far below the floor, so the version it
/// would have reported is not worth chasing.
const TOO_OLD: &str =
    "This robot is too old for this app, which needs robot 0.18.5 or newer. Update it with \
     `duckctl os apply` and try again.";

/// The greeting in a `hello` reply, or why there is none.
///
/// `METHOD_NOT_FOUND` is the one answer that means the robot predates the
/// greeting, and so this app. Any other refusal is passed on in the robot's
/// words; a result of a shape this build cannot read is a robot it cannot make
/// promises about, which is the floor again.
fn greeting_of(reply: &Value) -> Result<HelloResult, CallError> {
    if let Some(error) = reply.get("error") {
        if error.get("code").and_then(Value::as_i64)
            == Some(i64::from(duck_ipc_proto::code::METHOD_NOT_FOUND))
        {
            return Err(CallError::Other(TOO_OLD.to_string()));
        }
        let why = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("no reason given");
        return Err(CallError::Other(format!(
            "the robot refused to say hello: {why}"
        )));
    }
    reply
        .get("result")
        .cloned()
        .and_then(|r| serde_json::from_value(r).ok())
        .ok_or_else(|| CallError::Other(TOO_OLD.to_string()))
}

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
/// What may go over the wifi lane: not what changes the robot (a lane lost
/// mid-call must never become the same join or update sent twice over
/// Bluetooth), not a stream, and not `system.info` — the app's renewal of the
/// Bluetooth lease, which only means something on the radio.
fn rides_the_lane(call: &Call) -> bool {
    !matches!(call, Call::SystemInfo)
        && !matches!(
            call.destination().map(|(_, lane)| lane),
            Some(Lane::Operation | Lane::Stream)
        )
}

fn budget(call: &Call) -> Duration {
    match call.destination().map(|(_, lane)| lane) {
        // A lookup. `duckctl` uses the same 15s.
        Some(Lane::Prompt) | None => Duration::from_secs(15),
        // The network, or a radio sweep.
        Some(Lane::Slow) => Duration::from_secs(60),
        // Changes the robot, and the budget has to outlast the robot's own
        // deadline rather than guess at it: `configd` polls NetworkManager for
        // up to 45s before it calls a join failed, so a client that gives up
        // sooner gives up before the robot has decided.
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
    /// The PIN to authenticate with, every time the link comes up.
    ///
    /// The robot's own: since 0.18.8 it defaults to the last six digits of
    /// the serial on the robot's label, so it is typed once at setup and then
    /// remembered with the robot. Cleared when the robot refuses it, so a
    /// wrong one is asked for again rather than retried into the three-attempt
    /// limit `btd` closes the session at.
    pin: Mutex<Option<String>>,
    secure_credential: Mutex<Option<SecureCredential>>,
    secure_session: Arc<Mutex<Option<SecureSession>>>,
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
    next_id: AtomicU64,
    /// Set by the disconnect callback, read by the next call. A flag rather
    /// than a channel because there is exactly one consumer and it only ever
    /// asks "is what I have still good?".
    dropped: Arc<AtomicBool>,
    /// Authenticated and introduced: the link may carry calls. **Not the same
    /// as having a link** — between connecting and the PIN being accepted
    /// there is one, and a call sent on it then is refused by `btd` as
    /// unauthenticated. Cleared by [`Session::tear_down`].
    ready: AtomicBool,
    /// Held for the whole of connect, PIN and greeting, so concurrent callers
    /// wait for one of them to finish rather than each racing to reconnect.
    opening: AsyncMutex<()>,
    /// The same calls over wifi when the robot has the lane (`wifi_lane.rs`):
    /// tried first for what may ride it, Bluetooth when it cannot.
    lane: crate::wifi_lane::WifiLane,
}

impl Session {
    pub fn new(handler: &'static Handler, events: Arc<dyn Events>) -> Self {
        Self {
            handler,
            events,
            target: Mutex::new(None),
            expect_serial: Mutex::new(None),
            pin: Mutex::new(None),
            secure_credential: Mutex::new(None),
            secure_session: Arc::new(Mutex::new(None)),
            greeting: Mutex::new(None),
            link: AsyncMutex::new(None),
            writing: AsyncMutex::new(()),
            pending: Arc::new(Mutex::new(HashMap::new())),
            next_id: AtomicU64::new(1),
            dropped: Arc::new(AtomicBool::new(false)),
            ready: AtomicBool::new(false),
            opening: AsyncMutex::new(()),
            lane: crate::wifi_lane::WifiLane::default(),
        }
    }

    /// Resume a remembered robot: the address to try, and the serial it must
    /// turn out to be.
    pub async fn resume(&self, address: &str, serial: Option<String>, pin: Option<String>) {
        self.bind(address, pin).await;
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

    /// Point the session at a robot, with the PIN to open it. Does not
    /// connect: the first call does, and without a PIN it refuses with
    /// [`PIN_NEEDED`] before touching the radio.
    pub async fn bind(&self, address: &str, pin: Option<String>) {
        // A deliberate pick is consent to whatever answers there, so it clears
        // any expectation a resume had set.
        *self.expect_serial.lock().unwrap() = None;
        let credential = pin.as_deref().and_then(SecureCredential::parse);
        let legacy_pin = if credential.is_some() { None } else { pin };
        let changed_credential = {
            let mut held = self.secure_credential.lock().unwrap();
            let changed = *held != credential;
            *held = credential;
            changed
        };
        let new_pin = {
            let mut held = self.pin.lock().unwrap();
            let new = *held != legacy_pin;
            *held = legacy_pin;
            new
        };
        tracing::info!(%address, new_pin, "bound");
        let previous = self.target.lock().unwrap().replace(address.to_string());
        if previous.as_deref() != Some(address) || new_pin || changed_credential {
            // A different robot is a different session in every sense `btd`
            // cares about, so nothing from the old one may be reused.
            self.lane.forget().await;
            self.tear_down().await;
        }
    }

    /// Let go of the robot: close the link and forget the address, PIN and
    /// serial. For a robot being forgotten — a connection kept open to it
    /// would also keep it advertising as busy.
    pub async fn unbind(&self) {
        tracing::info!(address = ?self.bound_to(), "letting go");
        *self.target.lock().unwrap() = None;
        *self.pin.lock().unwrap() = None;
        *self.secure_credential.lock().unwrap() = None;
        *self.expect_serial.lock().unwrap() = None;
        self.lane.forget().await;
        self.tear_down().await;
    }

    /// The PIN the live session authenticated with — what to remember.
    pub fn pin(&self) -> Option<String> {
        self.pin.lock().unwrap().clone()
    }

    /// The `md1:` setup code the live session holds, spelled as it was typed —
    /// what `setup_code` keeps. `None` for a session opened with a PIN.
    pub fn setup_code(&self) -> Option<String> {
        let credential = self.secure_credential.lock().unwrap();
        credential.as_ref().map(SecureCredential::spelled)
    }

    /// The selected secure mode survives a transient BLE disconnect.
    /// The LAN gateway independently proves this key on every new tunnel. Returning `None`
    /// on BLE loss would silently switch that tunnel to the legacy unauthenticated path.
    pub(crate) fn media_credential(&self) -> Option<(String, [u8; 32])> {
        let credential = self.secure_credential.lock().unwrap();
        credential
            .as_ref()
            .map(|value| (value.robot_id.clone(), value.key))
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

    /// Make a call, connecting and authenticating if that is what it takes.
    ///
    /// **One transparent retry**, and only for a link that died rather than a
    /// call that was refused. A refusal is an answer: retrying it would turn
    /// one `PERMISSION_DENIED` into two and tell the user nothing new. A dead
    /// link is not an answer, and the whole point of this layer is that a
    /// screen never has to know one happened.
    ///
    /// **Over wifi first**, for what may ride the lane (`rides_the_lane`), when
    /// the robot has one; the lane answers "use Bluetooth" whenever it cannot.
    pub async fn call(&self, call: &Call) -> Result<Value, String> {
        if rides_the_lane(call) {
            if let Some(reply) = self
                .lane
                .call(call, self.media_credential(), budget(call))
                .await
            {
                if let Ok(r) = &reply {
                    self.learn_from(call, r).await;
                }
                return reply;
            }
        }
        let reply = match self.call_once(call).await {
            Err(CallError::Link(_)) => {
                self.tear_down().await;
                self.call_once(call).await.map_err(CallError::into_sentence)
            }
            other => other.map_err(CallError::into_sentence),
        };
        if let Ok(r) = &reply {
            self.learn_from(call, r).await;
        }
        reply
    }

    /// Where the robot is on the network, from any `net.status` answer: what
    /// the wifi lane needs, learned without asking.
    async fn learn_from(&self, call: &Call, reply: &Value) {
        if !matches!(call, Call::NetStatus) {
            return;
        }
        let ip = reply
            .get("result")
            .and_then(|r| r.get("ip4"))
            .and_then(Value::as_str)
            .and_then(|s| s.split('/').next())
            .and_then(|s| s.parse().ok());
        self.lane.learn_ip(ip).await;
    }

    async fn call_once(&self, call: &Call) -> Result<Value, CallError> {
        self.ensure_ready().await?;
        self.request(call).await
    }

    /// Connected, subscribed and authenticated, or an error saying which part
    /// failed.
    async fn ensure_ready(&self) -> Result<(), CallError> {
        // Cheap path first: an authenticated link that nothing has reported
        // dead.
        if self.is_ready().await {
            return Ok(());
        }

        let Some(address) = self.bound_to() else {
            return Err(CallError::Other(
                "No duck is selected. Go back to My ducks and pick one.".into(),
            ));
        };
        // Asked for before connecting: a connect and a bond is seconds of
        // radio to learn something already known here.
        let secure_credential = self.secure_credential.lock().unwrap().clone();
        let pin = self.pin();
        if pin.is_none() && secure_credential.is_none() {
            return Err(CallError::Other(PIN_NEEDED.into()));
        }

        // One opener at a time. A screen that reads on arrival and polls too
        // makes two calls at once on a link that is not up yet, and each
        // reconnecting on its own was a storm: the second sent its call on a
        // link the first had not authenticated yet, `btd` refused it, and the
        // refusal tore the first one's link down.
        let _opening = self.opening.lock().await;
        // Another caller may have finished opening while we waited.
        if self.is_ready().await {
            return Ok(());
        }

        // Android must finish its user-confirmed system bond before protected GATT writes.
        // Keep the dialog outside CONNECT_BUDGET: that budget times the radio, not a person.
        #[cfg(target_os = "android")]
        tauri_plugin_duck_bond::ensure_bond(&address)
            .await
            .map_err(CallError::Other)?;

        let mut guard = self.link.lock().await;
        self.dropped.store(false, Ordering::Release);
        if let Some(stale) = guard.take() {
            stale.close().await;
        }
        self.emit_state(LinkState::Connecting);

        tracing::info!(%address, "connecting");
        let (link, mut lines) =
            match tokio::time::timeout(CONNECT_BUDGET, self.open(&address)).await {
                Ok(opened) => opened.inspect_err(|e| {
                    let (CallError::Link(e) | CallError::Other(e)) = e;
                    tracing::warn!(%address, error = %e, "could not connect");
                })?,
                Err(_) => {
                    tracing::warn!(%address, "connect budget spent");
                    // Cancel whatever connect `blec` still has pending.
                    let _ = self.handler.disconnect().await;
                    return Err(CallError::Other(
                        "could not connect to the duck — is it close by and switched on?".into(),
                    ));
                }
            };

        if let Some(credential) = secure_credential.as_ref() {
            match tokio::time::timeout(
                Duration::from_secs(15),
                secure_handshake(&link, &mut lines, credential),
            )
            .await
            {
                Ok(Ok(secure)) => *self.secure_session.lock().unwrap() = Some(secure),
                other => {
                    link.close().await;
                    let reason = match other {
                        Ok(Err(error)) => error,
                        Err(_) => "secure BLE authentication timed out".into(),
                        _ => unreachable!(),
                    };
                    return Err(CallError::Other(reason));
                }
            }
        }

        spawn_pump(
            lines,
            self.pending.clone(),
            self.events.clone(),
            self.dropped.clone(),
            self.secure_session.clone(),
        );
        link::reached(&address);
        *guard = Some(link);
        drop(guard);

        // **Before anything else**, every time. §3.2 discards the session with
        // the peer, so a reconnecting phone is an unauthenticated one and a
        // caller that skipped this would get its own call refused instead.
        //
        // **A wrong PIN is a result, not an error**: `btd` answers
        // `authenticated: false` with the attempts left. Either way the link is
        // dropped — an unauthenticated one would refuse every call made on it —
        // and a refused PIN is forgotten, so the next attempt asks for one.
        if let Some(pin) = pin {
            let auth = self
                .request(&Call::SystemAuthenticate(AuthenticateParams { pin }))
                .await?;
            let accepted = auth
                .get("result")
                .and_then(|r| r.get("authenticated"))
                .and_then(Value::as_bool);
            if accepted != Some(true) {
                // Dropped here, but **not necessarily on the radio**: macOS keeps
                // the connection a while after it is let go and hands it back to
                // the next connect, so `btd`'s count of tries carries over. Hence
                // saying how many are left rather than promising a fresh three.
                self.tear_down().await;
                if accepted == Some(false) {
                    *self.pin.lock().unwrap() = None;
                    let left = auth
                        .pointer("/result/attempts_remaining")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    return Err(CallError::Other(match left {
                        0 => format!("{PIN_WRONG} It hung up; the next try reconnects."),
                        1 => format!("{PIN_WRONG} One more try before it hangs up."),
                        n => format!("{PIN_WRONG} {n} more tries before it hangs up."),
                    }));
                }
                let why = auth
                    .get("error")
                    .and_then(|e| e.get("message"))
                    .and_then(Value::as_str)
                    .unwrap_or("no answer");
                return Err(CallError::Other(crate::say::with_detail(
                    "The duck could not check the code. Try again in a moment.",
                    format!("the robot could not check the PIN: {why}"),
                )));
            }
        }

        // **Introduce ourselves, and require an answer.**
        //
        // This app supports robots from 0.18.5 onwards and nothing before, which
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
        //
        // **Only the robot saying it does not know `hello` means too old.**
        // Every daemon this app could meet has answered `hello` since its
        // first API versions, so a greeting that fails for any other reason
        // is the radio, not the release. A link that drops mid-greeting —
        // the usual thing during a reconnect — goes up as a `Link` error, so
        // `call` retries it without a word, where reading it as "too old"
        // used to flash a false alarm until the next call got through.
        let reply = self
            .request(&Call::Hello(HelloParams {
                api_version: API_VERSION,
                // Not named: a v59 robot refuses a hello that names its client.
                client: None,
            }))
            .await?;
        let greeting: HelloResult = greeting_of(&reply)?;
        let spoken = greeting.api_version;
        *self.greeting.lock().unwrap() = Some(greeting);

        if spoken < MIN_API_VERSION {
            return Err(CallError::Other(format!(
                "This robot speaks API v{spoken}, and this app needs v{MIN_API_VERSION} \
                 (robot 0.18.5) or newer. Update it with `duckctl os apply` and try again."
            )));
        }

        self.ready.store(true, Ordering::Release);
        self.emit_state(LinkState::Up);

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
                // A failed open may have hung up on purpose, and `blec` runs the
                // drop callback before its disconnect returns: not the next link.
                self.dropped.store(false, Ordering::Release);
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

        let method = call.method();
        let started = std::time::Instant::now();
        tracing::debug!(id, method, "→ request");
        if let Err(e) = self.write_line(&line).await {
            self.pending.lock().unwrap().remove(&id);
            let (CallError::Link(why) | CallError::Other(why)) = &e;
            tracing::warn!(id, method, error = %why, elapsed = ?started.elapsed(), "write failed");
            return Err(e);
        }

        match tokio::time::timeout(budget(call), rx).await {
            Ok(Ok(reply)) => {
                tracing::debug!(id, method, elapsed = ?started.elapsed(), "← reply");
                Ok(reply)
            }
            // The pump dropped the waiter, which it does when the line stream
            // ends — that is the link, not the call.
            Ok(Err(_)) => Err(CallError::Link("the link closed while waiting".into())),
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err(CallError::Other(crate::say::timeout(
                    call.method(),
                    budget(call),
                )))
            }
        }
    }

    /// Put one line on the wire, holding the write lock for its chunks only.
    async fn write_line(&self, line: &str) -> Result<(), CallError> {
        let _writing = self.writing.lock().await;
        let wire = {
            let mut secure = self.secure_session.lock().unwrap();
            match secure.as_mut() {
                Some(session) => {
                    if line.len() > MAX_CLIENT_CIPHERTEXT - 16 {
                        return Err(CallError::Other(
                            "BLE request is too large for an authenticated frame".into(),
                        ));
                    }
                    let ciphertext = session
                        .seal(line.as_bytes())
                        .map_err(|e| CallError::Link(format!("secure BLE write failed: {e:?}")))?;
                    Frame::Data(ciphertext)
                        .encode(MAX_CLIENT_LINE)
                        .map_err(|e| CallError::Other(format!("BLE request is too large: {e:?}")))?
                }
                None => line.to_owned(),
            }
        };
        let guard = self.link.lock().await;
        let Some(link) = guard.as_ref() else {
            return Err(CallError::Link("the link went away".into()));
        };
        link.write_line(&wire).await.map_err(CallError::Link)
    }

    async fn is_ready(&self) -> bool {
        self.ready.load(Ordering::Acquire)
            && !self.dropped.load(Ordering::Acquire)
            && self.link.lock().await.is_some()
    }

    /// Forget the link without touching which robot we are bound to.
    async fn tear_down(&self) {
        self.ready.store(false, Ordering::Release);
        *self.secure_session.lock().unwrap() = None;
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

async fn secure_handshake(
    link: &Link,
    lines: &mut tokio::sync::mpsc::UnboundedReceiver<String>,
    credential: &SecureCredential,
) -> Result<SecureSession, String> {
    let (client, first) = ClientStart::begin(&credential.key, &credential.robot_id)
        .map_err(|e| format!("cannot start secure BLE authentication: {e:?}"))?;
    let start = Frame::Start(first)
        .encode(MAX_CLIENT_LINE)
        .map_err(|e| format!("authentication frame: {e:?}"))?;
    link.write_line(&start).await?;
    let challenge = lines
        .recv()
        .await
        .ok_or("robot closed during secure authentication")?;
    let Frame::Challenge(challenge) = Frame::decode(&challenge, MAX_ROBOT_LINE)
        .map_err(|_| "robot did not answer secure authentication")?
    else {
        return Err("robot did not answer secure authentication".into());
    };
    let (client, proof) = client
        .receive(&challenge)
        .map_err(|_| "robot failed secure authentication")?;
    let confirm = Frame::Confirm(proof)
        .encode(MAX_CLIENT_LINE)
        .map_err(|e| format!("authentication frame: {e:?}"))?;
    link.write_line(&confirm).await?;
    let ready = lines
        .recv()
        .await
        .ok_or("robot closed during key confirmation")?;
    let Frame::Ready(ready) =
        Frame::decode(&ready, MAX_ROBOT_LINE).map_err(|_| "robot did not confirm the key")?
    else {
        return Err("robot did not confirm the key".into());
    };
    client
        .receive(&ready)
        .map_err(|_| "robot did not confirm the key".into())
}

/// Read lines until the link dies, handing each to whoever is waiting for it.
fn spawn_pump(
    mut lines: tokio::sync::mpsc::UnboundedReceiver<String>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>,
    events: Arc<dyn Events>,
    dropped: Arc<AtomicBool>,
    secure: Arc<Mutex<Option<SecureSession>>>,
) {
    tokio::spawn(async move {
        while let Some(line) = lines.recv().await {
            let plaintext = {
                let mut guard = secure.lock().unwrap();
                match guard.as_mut() {
                    Some(session) => {
                        let Ok(Frame::Data(ciphertext)) = Frame::decode(&line, MAX_ROBOT_LINE)
                        else {
                            break;
                        };
                        let Ok(bytes) = session.open(&ciphertext) else {
                            break;
                        };
                        let Ok(text) = String::from_utf8(bytes) else {
                            break;
                        };
                        text
                    }
                    None => line,
                }
            };
            let Ok(value) = serde_json::from_str::<Value>(&plaintext) else {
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
                // Id-less: a subscription notification. Not a reply, so no
                // waiter is resolved.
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
    /// What a screen is told. A dead link is said as one, in words, with the
    /// stack's own kept as the detail; everything else is already the
    /// sentence it should be.
    fn into_sentence(self) -> String {
        match self {
            CallError::Link(e) => crate::say::link(e),
            CallError::Other(e) => e,
        }
    }
}

/// Scan for robots. Needs no session — that is the point of it.
pub async fn scan(handler: &'static Handler) -> Result<Vec<link::Advertised>, String> {
    link::scan(handler).await
}

#[cfg(all(test, feature = "mock"))]
#[path = "session/tests.rs"]
mod tests;

#[cfg(test)]
mod budget_tests {
    use super::*;
    use duck_ipc_proto::PadPairParams;

    /// Pairing a pad holds the call for as long as the robot scans, and a
    /// budget shorter than that would report a pad that paired as a failure.
    /// The daemon files it in the long lane; this is the check that it still
    /// does, with room for the bond to finish after the scan.
    #[test]
    fn pairing_a_pad_outlasts_the_robots_own_search() {
        let scan = crate::commands::PAD_PAIR_SECONDS;
        let call = Call::PadPair(PadPairParams {
            mac: None,
            timeout_seconds: Some(scan),
        });
        assert!(budget(&call) >= Duration::from_secs(u64::from(scan) * 2));
    }

    /// Writing or reading a card waits for somebody to touch one to the head,
    /// for as long as the daemon will honour; a shorter budget would give up on
    /// a card that was written.
    #[test]
    fn a_card_wait_outlasts_the_longest_the_duck_honours() {
        use duck_ipc_proto::{NfcReadParams, NfcWriteParams};
        let longest = Some(NfcWriteParams::MAX_TIMEOUT_S);
        let write = Call::NfcWrite(NfcWriteParams {
            text: "walk_mode".into(),
            timeout_s: longest,
        });
        let read = Call::NfcRead(NfcReadParams { timeout_s: longest });
        for call in [write, read] {
            assert!(budget(&call) > Duration::from_secs(u64::from(NfcWriteParams::MAX_TIMEOUT_S)));
        }
    }
}

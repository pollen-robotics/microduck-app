//! What the webview may ask for.
//!
//! Every one of these returns a typed value or an error string. **React never
//! parses a robot reply** (`mobile-app.md` §3) — a JSON-RPC envelope, an
//! `error` object, a chunked notification and a reconnect are all handled
//! below this line, and a screen sees the result or a sentence.
//!
//! The list is short on purpose and will grow one call at a time. What BLE may
//! carry is `btd/src/route.rs` and nothing here widens it.

use duck_ipc_proto::{
    AccountLoginParams, AccountStatusResult, Call, ConnectResult, DoParams, EnableParams,
    HealthResult, IntentResult, LoadPolicyParams, LogsParams, LogsResult, Looks, NetConnectParams,
    NetForgetParams, NetScanResult, NetStatusResult, OsApplyParams, OsRing, OsSetParams, OsStatus,
    OsSwitchParams, PadForgetParams, PadForgetResult, PadPairParams, PadStatusResult,
    PoliciesResult, PolicyCheckResult, PolicyFetchParams, PolicyFetchResult, PolicyInstallParams,
    PolicyInstallResult, PolicySearchParams, PolicySearchResult, RebootMotorsParams, ServiceUnit,
    SetLooksParams, SetModeParams, SetNameParams, SetNameResult, SkillNameParams, SkillParams,
    SkillsResult, SoundParams, SoundTag, SystemInfoResult, TelemetryResult, TelemetrySetParams,
    VolumeParams, VolumeResult, MAX_LOG_LINES,
};
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::remembered::{self, Nearby, Remembered};
use crate::say;
use crate::session::Session;
use crate::setup_code;

/// Unwrap a JSON-RPC envelope into its result, or the error's message.
///
/// The errors name themselves — `METHOD_NOT_FOUND` for a route this release
/// does not have, `INVALID_PARAMS` for a parameter it does not know — which is
/// what `app-path-design.md` §3 says makes proceeding across a version
/// difference safe rather than merely optimistic. So the message is surfaced
/// rather than flattened into "failed".
///
/// **A code is a number on the wire** (`duck_ipc_proto::Error::code`), and
/// the few that say more than their message get a sentence of their own in
/// [`say::refusal`]. A name in its place — what a hand-written reply might
/// send — is still kept beside the message.
fn result_of(envelope: Value) -> Result<Value, String> {
    if let Some(error) = envelope.get("error") {
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("the robot refused the call");
        let code = error.get("code");
        if let Some(name) = code.and_then(Value::as_str) {
            return Err(format!("{name}: {message}"));
        }
        return Err(say::refusal(code.and_then(Value::as_i64), message));
    }
    Ok(envelope.get("result").cloned().unwrap_or(Value::Null))
}

/// The same, then into the type the daemon defines for this reply.
///
/// **This is the reuse §3 is about**, and it is worth being concrete: the type
/// below is `duck-ipc-proto`'s, not a copy of its shape. A field renamed in the
/// daemon fails this build. A client that kept its own struct would keep
/// compiling and start being wrong.
fn typed<T: serde::de::DeserializeOwned>(envelope: Value) -> Result<T, String> {
    serde_json::from_value(result_of(envelope)?).map_err(say::shape)
}

/// [`typed`], for the other modules that make calls.
pub(crate) fn typed_result<T: serde::de::DeserializeOwned>(envelope: Value) -> Result<T, String> {
    typed(envelope)
}

/// Choose a robot. Connecting is deferred to the first call that needs it,
/// which keeps a mistap on a list row from costing a bond.
#[tauri::command]
pub async fn select_robot(
    address: String,
    pin: Option<String>,
    session: State<'_, Session>,
) -> Result<(), String> {
    session.bind(&address, pin).await;
    Ok(())
}

/// What the link negotiated, for the diagnostics panel. `None` until something
/// has connected.
#[tauri::command]
pub async fn link_mtu(session: State<'_, Session>) -> Result<Option<u16>, String> {
    Ok(session.mtu().await)
}

/// Name, serial, uptime — the robot describing itself.
///
/// **This is where a remembered robot is checked**, because it is the first
/// moment the robot says who it is. A session that is resuming holds out for a
/// serial (`Session::expect_serial`); one that is obeying a tap holds out for
/// nothing. A mismatch is refused rather than adopted: a Bluetooth address that
/// has moved to another board would otherwise hand somebody a different robot
/// under their own robot's name, and on a shelf of three that is a real thing
/// to do to someone.
///
/// A match — or a deliberate pick — is remembered, which also keeps the stored
/// name current after a rename.
#[tauri::command]
pub async fn system_info(
    app: AppHandle,
    session: State<'_, Session>,
) -> Result<SystemInfoResult, String> {
    let info: SystemInfoResult = typed(session.call(&Call::SystemInfo).await?)?;

    is_the_expected_robot(session.expected_serial().as_deref(), &info)?;
    session.serial_confirmed();

    if let Some(address) = session.bound_to() {
        remembered::upsert(
            &app,
            Remembered {
                serial: info.serial.clone(),
                address,
                name: info.name.clone(),
                ipv4: None,
                last_used: remembered::now(),
                // The one it just authenticated with, which is what makes
                // opening it again a single tap. `None` for a setup code, which
                // is never written to this file — see below.
                pin: session.pin(),
            },
        );
    }

    // The setup code it just authenticated with goes to the platform's secret
    // store instead, so this is the one place a code is saved: only one that
    // worked, and a newer one replaces it. A robot now opened with a PIN has
    // left secure mode, so a code still stored for it would only fail.
    if let Some(serial) = info.serial.as_deref() {
        match session.setup_code() {
            Some(code) => setup_code::save(serial, &code),
            None => setup_code::forget(serial),
        }
    }

    Ok(info)
}

/// Is this the robot the app was resuming?
///
/// `None` expected means nobody is claiming anything — a deliberate pick from
/// the list is consent to whatever answers at that address, and there is
/// nothing to check.
///
/// An expectation the robot cannot meet is refused rather than adopted, which
/// includes a robot that reports no serial at all: it cannot prove it is the
/// one that was remembered, and "probably fine" is not a thing to assume about
/// whose robot you are about to reconfigure.
fn is_the_expected_robot(expected: Option<&str>, info: &SystemInfoResult) -> Result<(), String> {
    let Some(expected) = expected else {
        return Ok(());
    };
    if info.serial.as_deref() == Some(expected) {
        return Ok(());
    }
    Err(format!(
        "This is a different robot — it calls itself {} and is not the one this app remembers. \
         Its Bluetooth address may have been reused. Pick it from the list again if it is the \
         one you want.",
        info.name
    ))
}

/// What the robot said about itself.
///
/// The version is here to be *shown*, not weighed: the session already refused
/// anything below the floor before a screen could ask, so by the time this
/// answers, the robot is one this app supports.
#[tauri::command]
pub fn robot_greeting(session: State<'_, Session>) -> Option<Greeting> {
    session.greeting().map(|hello| Greeting {
        api_version: hello.api_version,
        daemon_version: hello.daemon_version.map(|v| v.to_string()),
        revision: hello.revision,
    })
}

/// Whether this build can read a setup-code QR with the camera: phones only.
#[tauri::command]
pub fn can_scan() -> bool {
    cfg!(mobile)
}

/// The robot's version, for a screen that wants to show it.
#[derive(serde::Serialize)]
pub struct Greeting {
    pub api_version: u32,
    pub daemon_version: Option<String>,
    pub revision: Option<String>,
}

/// The robots this phone knows, most recently used first.
///
/// Read before anything connects, so the first screen can name them rather than
/// show a scan — and so it knows whether there are any, which decides between
/// the list and setting one up.
#[tauri::command]
pub fn known_robots(app: AppHandle) -> Vec<Remembered> {
    remembered::load(&app)
}

/// One sweep, sorted into the known robots (heard or not) and new ones.
///
/// What was heard about a known robot — where its radio is, which IPv4 it
/// carries — is written back, as a cache. Neither is trusted until the robot
/// has said its serial.
#[tauri::command]
pub async fn look_around(app: AppHandle) -> Result<Nearby, String> {
    let handler = tauri_plugin_blec::get_handler().map_err(|e| e.to_string())?;
    let sweep = crate::session::scan(handler).await?;
    let nearby = remembered::sort(remembered::load(&app), sweep.seen, &sweep.in_use);
    remembered::note(&app, &nearby);
    Ok(nearby)
}

/// Point the session at a known robot, heard at `address`, **insisting on its
/// serial**.
///
/// The address may not be the one remembered — a sighting matched by name is
/// a robot whose Bluetooth address moved (§8.6) — and that is exactly why the
/// serial is held out for: `system_info`, the first call, refuses anything
/// else. Connecting is deferred to that call.
#[tauri::command]
pub async fn open_known(
    app: AppHandle,
    address: String,
    serial: Option<String>,
    pin: Option<String>,
    session: State<'_, Session>,
) -> Result<(), String> {
    // A PIN or code typed on the card wins over the stored one, which is the one
    // that just failed. Then the robot's setup code from the secret store, then
    // its PIN from `robots.json`. Both are looked up by serial here rather than
    // round-tripped through the webview.
    let pin = pin
        .or_else(|| serial.as_deref().and_then(setup_code::load))
        .or_else(|| remembered::pin_of(&app, serial.as_deref(), &address));
    session.resume(&address, serial, pin).await;
    Ok(())
}

/// Stop knowing a robot, and let go of it if this session holds it. Does not
/// change anything on the robot itself.
///
/// Letting go matters beyond tidiness: while connected, `btd` advertises as
/// busy, and setting the same robot up again straight after would find it
/// twice.
#[tauri::command]
pub async fn forget_robot(
    app: AppHandle,
    serial: Option<String>,
    address: String,
    session: State<'_, Session>,
) -> Result<(), String> {
    remembered::forget(&app, serial.as_deref(), &address);
    if let Some(serial) = serial.as_deref() {
        setup_code::forget(serial);
    }
    if session.bound_to().as_deref() == Some(address.as_str()) {
        session.unbind().await;
    }
    Ok(())
}

/// Let go of whichever robot this session holds, still knowing it.
///
/// Back on My ducks: a session kept open there keeps `btd` advertising as
/// busy, so the scan on that screen does not offer the robot the app itself
/// is holding, until `btd` drops the idle session a minute later.
#[tauri::command]
pub async fn let_go(session: State<'_, Session>) -> Result<(), String> {
    session.unbind().await;
    Ok(())
}

/// Make it quack, so whoever is setting it up can tell it from the others.
///
/// §8.2's `identify` is still a physical signal nobody has built; a sound is one
/// every robot already makes, and `btd` routes it.
#[tauri::command]
pub async fn robot_chirp(session: State<'_, Session>) -> Result<Value, String> {
    result_of(
        session
            .call(&Call::RobotSound(SoundParams {
                tag: SoundTag::Chirp,
                hold: None,
            }))
            .await?,
    )
}

/// Play one of the duck's sounds: a quack, a hello, a honk…
///
/// Over Bluetooth on every robot (`btd` routes `robot.sound`), awake or asleep:
/// a sound needs no motors, which is what makes it the first thing on the home
/// screen. The tag is the daemon's own enum, so a name it does not have fails
/// to deserialise here rather than reaching the robot.
#[tauri::command]
pub async fn robot_sound(tag: SoundTag, session: State<'_, Session>) -> Result<Value, String> {
    result_of(
        session
            .call(&Call::RobotSound(SoundParams { tag, hold: None }))
            .await?,
    )
}

/// What a play call over Bluetooth came to.
///
/// **`over_ble: false` is not a failure.** A `btd` older than the one that
/// routes the games, sing and light refuses them with `PERMISSION_DENIED` —
/// "this method exists, this transport may not use it". The same call goes
/// through over the video connection, so the screen sends it there (with the
/// picture hidden) instead of showing an error, and a robot with the newer
/// `btd` simply answers here.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct OverBle {
    pub over_ble: bool,
    pub accepted: bool,
    pub reason: Option<String>,
}

/// Read a reply to a call that some robots refuse over Bluetooth.
fn over_ble(envelope: Value) -> Result<OverBle, String> {
    let code = envelope
        .get("error")
        .and_then(|e| e.get("code"))
        .and_then(Value::as_i64);
    if code == Some(i64::from(duck_ipc_proto::code::PERMISSION_DENIED)) {
        return Ok(OverBle {
            over_ble: false,
            accepted: false,
            reason: None,
        });
    }
    let reply = result_of(envelope)?;
    Ok(OverBle {
        over_ble: true,
        // `ThereminResult` and `IntentResult` both read a missing `accepted` as true.
        accepted: reply
            .get("accepted")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        reason: reply
            .get("reason")
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

/// Switch a game, sing or the light, over Bluetooth: the same call the video
/// connection sends (`teleop.rs`'s `PlayMode`), so the two can never disagree
/// about what "laser chase" means on the wire.
#[tauri::command]
pub async fn robot_play(
    mode: crate::teleop::PlayMode,
    on: bool,
    session: State<'_, Session>,
) -> Result<OverBle, String> {
    over_ble(session.call(&mode.call(on)).await?)
}

/// Which of the robot's switches are on (`robot.mode`), as it says them — the
/// laser, theremin and light fields arrive with v67, absent while off. `None`
/// from a `btd` that does not route it: the screen then goes by what this
/// phone last switched.
#[tauri::command]
pub async fn robot_mode(session: State<'_, Session>) -> Result<Option<Value>, String> {
    let envelope = session.call(&Call::RobotMode).await?;
    let code = envelope
        .get("error")
        .and_then(|e| e.get("code"))
        .and_then(Value::as_i64);
    if code == Some(i64::from(duck_ipc_proto::code::PERMISSION_DENIED)) {
        return Ok(None);
    }
    result_of(envelope).map(Some)
}

/// Is the robot alright? The one `robot.*` call a settings screen wants.
#[tauri::command]
pub async fn robot_health(session: State<'_, Session>) -> Result<HealthResult, String> {
    typed(session.call(&Call::RobotHealth).await?)
}

/// Which daemons are up, and which release each is running.
///
/// The one daemon it cannot report on is `btd` itself — which answering at all
/// proves is running (`btd/src/route.rs`).
#[tauri::command]
pub async fn system_services(session: State<'_, Session>) -> Result<Vec<ServiceUnit>, String> {
    typed(session.call(&Call::SystemServices).await?)
}

/// Which network the robot is on, and what it knows.
#[tauri::command]
pub async fn net_status(session: State<'_, Session>) -> Result<NetStatusResult, String> {
    typed(session.call(&Call::NetStatus).await?)
}

/// A radio sweep for networks. Slow by nature — `btd` puts it on its own lane
/// so it does not block anything else (`app-path-design.md` §3.5), and the
/// session's one timeout is sized for it.
#[tauri::command]
pub async fn net_scan(session: State<'_, Session>) -> Result<NetScanResult, String> {
    typed(session.call(&Call::NetScan).await?)
}

/// Join a network.
///
/// Setup-code sessions encrypt this payload before any BLE write. Legacy PIN sessions depend
/// on the robot requiring link encryption; production provisioning uses the authenticated path.
#[tauri::command]
pub async fn net_connect(
    ssid: String,
    passphrase: String,
    session: State<'_, Session>,
) -> Result<Value, String> {
    // An empty box means an open network, and `psk: None` is how the daemon
    // spells that — sending `""` would have NetworkManager try to authenticate
    // with an empty key instead.
    let psk = (!passphrase.is_empty()).then_some(passphrase);
    joined(typed(
        session
            .call(&Call::NetConnect(NetConnectParams { ssid, psk }))
            .await?,
    )?)
}

/// **A failed join is a reply, not an error**, on the wire: `outcome: failed`
/// with a reason. Passed on as a success it was ignored — the screen waited
/// fifteen seconds for an address that was never coming, then showed nothing
/// at all for a mistyped password. So it becomes the error it is, in words.
fn joined(result: ConnectResult) -> Result<Value, String> {
    match result {
        ConnectResult::Failed { reason, detail } => Err(say::wifi(&reason, detail.as_deref())),
        connected => serde_json::to_value(connected).map_err(|e| e.to_string()),
    }
}

/// Forget a network the robot knows.
#[tauri::command]
pub async fn net_forget(ssid: String, session: State<'_, Session>) -> Result<Value, String> {
    result_of(
        session
            .call(&Call::NetForget(NetForgetParams { ssid }))
            .await?,
    )
}

// ── updating the OS, which is how a robot gets a new release ─────────────────
//
// Every robot runs the `microduck_yocto` image: two root filesystem slots, A
// and B, written by RAUC. A release is a whole image, installed into the slot
// that is not booted and rebooted into; the bootloader falls back to the old
// slot if the new one does not come up. `updaterd` only triggers the image's
// own `microduck-osupdate` (`updater-design.md` §11 in the daemon repo).
//
// That is why there is no `update.*` here any more. Updating the daemon on its
// own is for dev boards, done by whoever is holding one with `robotctl`; a
// robot somebody owns gets its daemon inside the image.
//
// All four answer the same thing, [`OsStatus`], and none of them streams: the
// screen polls `os.status`, expects the link to drop at `rebooting`, and reads
// `last_result` once the robot is back.

/// Which slot is booted, what the channel offers, and where an update is.
#[tauri::command]
pub async fn os_status(session: State<'_, Session>) -> Result<OsStatus, String> {
    typed(session.call(&Call::OsStatus).await?)
}

/// Ask the channel what is newest. Reaches the network, so it is on the slow
/// lane. Answers `BUSY` while an update runs.
#[tauri::command]
pub async fn os_check(session: State<'_, Session>) -> Result<OsStatus, String> {
    typed(session.call(&Call::OsCheck).await?)
}

/// Install a build: the channel's newest when `build` is `None`, or the one
/// named — an older one included, which is how a robot goes back to a given
/// OS when the other slot does not hold it.
///
/// **The reply comes back once the download is under way**, not when it is
/// done; a refusal the image makes at once (already running it, no manifest)
/// is an error here rather than a phase that turns idle a second later. The
/// robot then reboots, and the link drops for as long as that takes.
#[tauri::command]
pub async fn os_apply(
    build: Option<String>,
    session: State<'_, Session>,
) -> Result<OsStatus, String> {
    typed(
        session
            .call(&Call::OsApply(OsApplyParams {
                build,
                interrupt_sessions: false,
            }))
            .await?,
    )
}

/// Reboot into the other slot, downloading nothing — the undo of an update.
/// The image refuses a slot RAUC has not seen boot healthy.
#[tauri::command]
pub async fn os_switch(session: State<'_, Session>) -> Result<OsStatus, String> {
    typed(
        session
            .call(&Call::OsSwitch(OsSwitchParams {
                interrupt_sessions: false,
            }))
            .await?,
    )
}

/// The owner's say over automatic updates: whether the robot installs what
/// Pollen's fleet server sends it, and which early ring it joins. A field left
/// `None` keeps its value.
///
/// **Only a robot whose `os.status` carries `auto_updates` has the switch.**
/// An older daemon answers METHOD_NOT_FOUND and an older image NOT_SUPPORTED,
/// so the screen offers this only when that field is there. Turning updates
/// off while one installs answers BUSY; the screen hides the switch then.
#[tauri::command]
pub async fn os_set(
    auto_updates: Option<bool>,
    ring: Option<OsRing>,
    session: State<'_, Session>,
) -> Result<OsStatus, String> {
    typed(
        session
            .call(&Call::OsSet(OsSetParams { auto_updates, ring }))
            .await?,
    )
}

// ── gamepads ────────────────────────────────────────────────────────────────
//
// A pad is paired to the **robot**, not to the phone: `padd` on the board reads
// it and drives, and the phone only asks `configd` which pads it knows and to
// take the one in pairing mode now. All three are routed over Bluetooth by
// `btd` for that reason — pairing needs somebody standing next to the robot
// holding a pad, which is the same physical-presence claim BLE already makes.

/// The pads this robot is bonded to, connected first, and whether `padd` — the
/// service that drives from one — is running.
#[tauri::command]
pub async fn pad_status(session: State<'_, Session>) -> Result<PadStatusResult, String> {
    typed(session.call(&Call::PadStatus).await?)
}

/// How long the robot looks for a pad in pairing mode. The robot's own default
/// is 15 s, sized for a script; a person reading the instructions on a phone
/// and then finding the sync button needs longer. Below `configd`'s 120 s cap.
pub(crate) const PAD_PAIR_SECONDS: u32 = 30;

/// Pair whichever pad is in pairing mode now.
///
/// **A refusal is an answer, not an error**: nothing found, two pads at once,
/// BlueZ said no — each is a `PadPairResult::Failed` the screen explains.
/// Only the machinery failing comes back as `Err`. With `mac`, only that pad.
///
/// **Passed through untyped**, unlike `pad_status`: an `ambiguous` refusal
/// from API v51 on lists the pads it saw (`candidates`), and parsing it into
/// this build's `PadPairResult` would drop the one field the screen needs to
/// offer a choice. The screen reads it as optional.
#[tauri::command]
pub async fn pad_pair(mac: Option<String>, session: State<'_, Session>) -> Result<Value, String> {
    result_of(
        session
            .call(&Call::PadPair(PadPairParams {
                mac,
                timeout_seconds: Some(PAD_PAIR_SECONDS),
            }))
            .await?,
    )
}

/// Drop a pad's bond, so it stops reconnecting to this robot.
#[tauri::command]
pub async fn pad_forget(
    mac: String,
    session: State<'_, Session>,
) -> Result<PadForgetResult, String> {
    typed(
        session
            .call(&Call::PadForget(PadForgetParams { mac }))
            .await?,
    )
}

/// Give the robot a name.
///
/// **Renaming from the app is the reason this method exists** (`route.rs`), and
/// it is the user-side answer to a problem §8.2 leaves open: three robots in a
/// list have three distinct derived names, and none of them says which one is
/// in your hands. Nothing in the tree can make a robot wave yet — but somebody
/// who calls theirs "kitchen" has solved their own version of the problem, and
/// that costs no hardware.
///
/// **Show what comes back, not what was sent.** The robot stores a trimmed
/// version and the reply says so; a screen that echoed the input would show a
/// name the robot does not have.
///
/// The advertisement follows within a few seconds — `btd` polls `configd`
/// rather than watching for this call, so the name in a scan list is eventually
/// the new one without anything here having to arrange it.
#[tauri::command]
pub async fn set_name(name: String, session: State<'_, Session>) -> Result<SetNameResult, String> {
    typed(
        session
            .call(&Call::SystemSetName(SetNameParams { name }))
            .await?,
    )
}

/// Keep the shell colour and sticker pattern on the duck (`system.setLooks`,
/// API v78), where another phone and the vet book's card find them. An older
/// robot refuses it by name; `syncLooks.ts` does not ask one.
#[tauri::command]
pub async fn set_looks(
    colour: String,
    pattern: String,
    session: State<'_, Session>,
) -> Result<Looks, String> {
    typed(
        session
            .call(&Call::SystemSetLooks(SetLooksParams { colour, pattern }))
            .await?,
    )
}

/// The duck's speaker level, percent. A robot older than API v66 answers
/// METHOD_NOT_FOUND, and the settings screen reads that as "no volume row".
#[tauri::command]
pub async fn robot_volume(session: State<'_, Session>) -> Result<VolumeResult, String> {
    typed(session.call(&Call::RobotVolume).await?)
}

/// Set the speaker level: heard at once, and kept across a restart. The level
/// as *stored* comes back — show that rather than the slider's own value.
#[tauri::command]
pub async fn set_volume(volume: u8, session: State<'_, Session>) -> Result<VolumeResult, String> {
    typed(
        session
            .call(&Call::RobotSetVolume(VolumeParams { volume }))
            .await?,
    )
}

/// Whether the duck shares anonymous usage data. A robot older than API v47
/// answers METHOD_NOT_FOUND; the settings screen hides the row on any failed
/// read, as it does the volume's, and reopening Settings reads it again.
#[tauri::command]
pub async fn telemetry_status(session: State<'_, Session>) -> Result<TelemetryResult, String> {
    typed(session.call(&Call::TelemetryStatus).await?)
}

/// The owner's switch: applies at once and survives reboots and updates. Off
/// also deletes the robot's id and whatever it had not sent yet.
#[tauri::command]
pub async fn set_telemetry(
    enabled: bool,
    session: State<'_, Session>,
) -> Result<TelemetryResult, String> {
    typed(
        session
            .call(&Call::TelemetrySet(TelemetrySetParams { enabled }))
            .await?,
    )
}

/// Restart the robot.
///
/// Drastic but recoverable, and it is what an app offers when a robot is
/// confused — the alternative being "unplug it", which for a walking robot is
/// worse. Unlike `update.resetToGolden` it discards nothing, which is why one
/// is routed over a radio and the other never will be.
///
/// The link goes with it, and that needs no handling: the session reconnects
/// when the robot comes back, the same as it does through an update.
#[tauri::command]
pub async fn system_reboot(session: State<'_, Session>) -> Result<Value, String> {
    result_of(session.call(&Call::SystemReboot).await?)
}

/// The tail of one daemon's journal.
///
/// **The call this transport exists for, in the case it exists for.** A robot
/// whose wifi never came up, or whose `robotd` died on boot, cannot be reached
/// by ssh — and that robot is exactly the one whose journal somebody needs
/// (`btd/src/route.rs`). Refusing it here would mean the logs are readable over
/// every transport except the one available when things are broken.
///
/// It is also the largest reply this app asks for, which is not incidental: a
/// journal tail is what found `btd` sending notification values two bytes over
/// the 512-octet limit a characteristic value may hold, because it was the only
/// reply long enough to cross a chunk boundary.
///
/// `configd` picks the unit from a fixed list and refuses anything else, so an
/// unknown name comes back naming the ones it will read rather than as a shrug.
/// `lines` is clamped on the robot's side too; passing a number past the
/// ceiling is not an error.
#[tauri::command]
pub async fn system_logs(
    unit: String,
    lines: usize,
    boot: i32,
    session: State<'_, Session>,
) -> Result<LogsResult, String> {
    typed(
        session
            .call(&Call::SystemLogs(LogsParams {
                unit,
                lines: lines.min(MAX_LOG_LINES),
                boot,
            }))
            .await?,
    )
}

// ── the Hugging Face account ─────────────────────────────────────────────────
//
// Signing the robot in is what makes it reachable from outside the LAN at all,
// and BLE is the transport for it — `btd/src/route.rs` says why at length, and
// the short version is that it is the *only* transport that works on a duck
// fresh out of a box. A robot with no wifi has no console to open and no LAN to
// open it from, so joining a network and signing in is one flow on one radio.

/// Who the robot belongs to, plus any login still in flight.
///
/// Three independent facts rather than one state: a forced login can be in
/// flight while the robot still belongs to the previous account, and a failed
/// one leaves both the old account and a reason.
#[tauri::command]
pub async fn account_status(session: State<'_, Session>) -> Result<AccountStatusResult, String> {
    typed(session.call(&Call::AccountStatus).await?)
}

/// Begin the device flow, and get back a code for a person to read.
///
/// **The reply is the point**: about eighty bytes carrying a short code, and
/// the robot does the polling from there. So the phone needs no link at all
/// while the user is off approving it, which is what makes iOS tearing the GATT
/// link down mid-flow a non-event rather than a lost login.
#[tauri::command]
pub async fn account_login(force: bool, session: State<'_, Session>) -> Result<Value, String> {
    result_of(
        session
            .call(&Call::AccountLogin(AccountLoginParams { force }))
            .await?,
    )
}

/// Forget the account. The robot stops being reachable from outside its LAN.
#[tauri::command]
pub async fn account_logout(session: State<'_, Session>) -> Result<Value, String> {
    result_of(session.call(&Call::AccountLogout).await?)
}

#[cfg(test)]
mod tests {
    use super::{is_the_expected_robot, joined, over_ble, result_of, typed, OverBle};
    use duck_ipc_proto::{NetScanResult, NetStatusResult, SystemInfoResult};
    use serde_json::json;

    /// An older `btd` refuses sing and light by transport: the screen is told
    /// to use the video connection, not shown an error.
    #[test]
    fn refused_over_bluetooth_is_an_answer_not_an_error() {
        let refused = json!({
            "jsonrpc": "2.0", "id": 1,
            "error": { "code": duck_ipc_proto::code::PERMISSION_DENIED,
                       "message": "robot.theremin is not available over Bluetooth" }
        });
        assert_eq!(
            over_ble(refused).unwrap(),
            OverBle {
                over_ble: false,
                accepted: false,
                reason: None
            }
        );
    }

    /// A robot that routes it answers here, yes or no; any other error is
    /// still an error.
    #[test]
    fn a_robot_that_routes_it_answers_here() {
        let took = json!({ "jsonrpc": "2.0", "id": 1, "result": { "accepted": true } });
        assert!(over_ble(took).unwrap().over_ble);
        let declined = json!({
            "jsonrpc": "2.0", "id": 1,
            "result": { "accepted": false, "reason": "no voice" }
        });
        let said = over_ble(declined).unwrap();
        assert!(said.over_ble && !said.accepted);
        assert_eq!(said.reason.as_deref(), Some("no voice"));
        let other = json!({
            "jsonrpc": "2.0", "id": 1, "error": { "code": -32601, "message": "nope" }
        });
        assert!(over_ble(other).is_err());
    }

    fn info(name: &str, serial: Option<&str>) -> SystemInfoResult {
        SystemInfoResult {
            name: name.into(),
            serial: serial.map(str::to_string),
            uptime_seconds: 42,
            // A duck on a desk. The field arrived with API v31, and this
            // helper failing to compile without it is the dependency working:
            // the app learns about a protocol change from its own build.
            simulated: false,
            looks: None,
        }
    }

    /// A deliberate pick expects nothing, so whatever answers is what was
    /// chosen.
    #[test]
    fn a_pick_from_the_list_adopts_whatever_answers() {
        assert!(is_the_expected_robot(None, &info("duck-c51b", Some("abc"))).is_ok());
        assert!(is_the_expected_robot(None, &info("duck-c51b", None)).is_ok());
    }

    /// Resuming onto the same robot is the ordinary case.
    #[test]
    fn a_matching_serial_is_the_robot_that_was_remembered() {
        assert!(is_the_expected_robot(Some("abc"), &info("duck-c51b", Some("abc"))).is_ok());
    }

    /// **The case this exists for.** A Bluetooth address that has moved to
    /// another board would otherwise hand somebody a different robot under
    /// their own robot's name — and then write their wifi credentials into it.
    #[test]
    fn a_reused_address_is_refused_by_name() {
        let refusal = is_the_expected_robot(Some("abc"), &info("duck-9f02", Some("xyz")))
            .expect_err("a different serial must not be adopted");
        assert!(refusal.contains("duck-9f02"), "{refusal}");
        assert!(refusal.contains("different robot"), "{refusal}");
    }

    /// A robot with no serial cannot prove it is the one that was remembered,
    /// and "probably fine" is not an assumption to make about whose robot is
    /// about to be reconfigured.
    #[test]
    fn a_robot_that_cannot_identify_itself_is_not_assumed_to_be_the_one() {
        assert!(is_the_expected_robot(Some("abc"), &info("duck-c51b", None)).is_err());
    }

    /// The ordinary case: a `result` comes back as itself.
    #[test]
    fn a_result_is_unwrapped_from_its_envelope() {
        let envelope = json!({ "jsonrpc": "2.0", "id": 1, "result": { "state": "connected" } });
        assert_eq!(
            result_of(envelope).unwrap(),
            json!({ "state": "connected" })
        );
    }

    /// A method this release does not have, or a parameter it does not know,
    /// names itself — `app-path-design.md` §3 says that is what makes carrying
    /// on across a version difference safe rather than merely optimistic. So
    /// the code is kept rather than flattened into "the call failed".
    #[test]
    fn an_error_keeps_the_name_the_robot_gave_it() {
        let envelope = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "error": { "code": "METHOD_NOT_FOUND", "message": "no such method" },
        });
        let message = result_of(envelope).unwrap_err();
        assert!(message.contains("METHOD_NOT_FOUND"), "{message}");
        assert!(message.contains("no such method"), "{message}");
    }

    /// A code as the wire carries it, a number, and one that says more than
    /// its message: the sentence first, the robot's words kept after it.
    #[test]
    fn a_numeric_code_that_means_something_gets_a_sentence() {
        let envelope = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "error": { "code": duck_ipc_proto::code::BUSY, "message": "an update is running" },
        });
        let message = result_of(envelope).unwrap_err();
        assert!(message.starts_with("The duck is busy"), "{message}");
        assert!(message.ends_with("an update is running"), "{message}");
    }

    /// A 1.4.2 duck's `os.status` has no switch, and reads as "no switch", not
    /// as off; a 1.5.0 duck's reads back what the owner set.
    #[test]
    fn os_status_tells_a_duck_with_the_switch_from_one_without() {
        use duck_ipc_proto::{OsRing, OsStatus};
        let old = json!({ "jsonrpc": "2.0", "id": 1, "result": {
            "machine": "microduck-face-board-v1", "phase": "idle", "progress": 0, "builds": [],
        }});
        let old: OsStatus = typed(old).unwrap();
        assert_eq!((old.auto_updates, old.ring), (None, None));

        let new = json!({ "jsonrpc": "2.0", "id": 1, "result": {
            "machine": "microduck-face-board-v1", "phase": "idle", "progress": 0, "builds": [],
            "auto_updates": false, "ring": "beta-tester",
        }});
        let new: OsStatus = typed(new).unwrap();
        assert_eq!(new.auto_updates, Some(false));
        assert_eq!(new.ring, Some(OsRing::BetaTester));
    }

    /// A wrong password comes back as a reply, and has to leave as an error.
    #[test]
    fn a_failed_join_is_an_error_in_words() {
        use duck_ipc_proto::{ConnectFailure, ConnectResult};
        let refused = joined(ConnectResult::Failed {
            reason: ConnectFailure::BadKey,
            detail: None,
        });
        assert_eq!(
            refused.unwrap_err(),
            "Wrong password. Check it and try again."
        );
        let ok = joined(ConnectResult::Connected {
            ssid: "home".into(),
            ip4: None,
        });
        assert!(ok.is_ok());
    }

    /// An error with no code still has to say something a person can act on.
    #[test]
    fn an_error_without_a_code_still_reads() {
        let envelope = json!({ "error": { "message": "the robot is busy" } });
        assert_eq!(result_of(envelope).unwrap_err(), "the robot is busy");
    }

    /// The daemon's own types, parsed from the daemon's own serialisation.
    ///
    /// Not circular: what it pins is that these commands read the `result` of
    /// the envelope rather than the envelope, which is the mistake that
    /// produces a shape error against a robot that answered perfectly well.
    #[test]
    fn a_typed_reply_is_read_from_the_result_and_not_the_envelope() {
        let status = NetStatusResult {
            state: duck_ipc_proto::NetState::Connected,
            ssid: Some("Livebox".into()),
            signal: Some(62),
            ip4: Some("192.168.1.50".into()),
            ip6: None,
            mac: None,
            iface: Some("wlan0".into()),
            joining: None,
        };
        let envelope = json!({ "jsonrpc": "2.0", "id": 1, "result": status });
        let read: NetStatusResult = typed(envelope).unwrap();
        assert_eq!(read.ssid.as_deref(), Some("Livebox"));
        assert_eq!(read.state, duck_ipc_proto::NetState::Connected);
    }

    /// A reply whose shape this build does not expect says so in words, naming
    /// the field — which is what turned a corrupted `security` key into a
    /// legible complaint rather than a blank screen.
    #[test]
    fn a_shape_mismatch_names_the_field() {
        let envelope = json!({
            "result": { "networks": [{ "ssid": "x", "signal": 30, "saved": false }] },
        });
        let message = typed::<NetScanResult>(envelope).unwrap_err();
        assert!(message.contains("security"), "{message}");
        assert!(message.contains("shape this app expects"), "{message}");
    }
}

// ── gaits, and trying somebody else's ────────────────────────────────────────
//
// The most obviously appealing thing in the routed set, and `btd/src/route.rs`
// is careful about why it is allowed: what makes it survivable is unchanged and
// was always the point — the manifest gate before the download, the shape gate
// at load, the joint clamps, the fall reflex. So this was never about danger.
// It was about who is *watching*, and BLE answers that better than anything
// else: ten metres of radio range means whoever tapped it is looking at the
// robot, and the bond is PIN-checked.
//
// Two facts the screen above these has to carry, because a person tapping
// "try" deserves both. **A load that fails keeps the controller that was
// running**, so the failure mode is "nothing happened" rather than a gaitless
// robot on the floor. And **this persists**: `robotd` writes the slot into its
// config before it queues the swap, so a gait chosen from a phone is the gait
// the robot boots into. Undo is real and it is one call.

/// The vet book (`robot.vetbook`, API v42): the duck's lifetime record —
/// hours on, metres walked, falls, every servo and what it has been through,
/// and its dated events. A read, routed over Bluetooth; a `robotd` older than
/// v42 answers METHOD_NOT_FOUND, which the page says as "update the duck".
#[tauri::command]
pub async fn robot_vetbook(
    session: State<'_, Session>,
) -> Result<duck_ipc_proto::vetbook::Vetbook, String> {
    typed(session.call(&Call::RobotVetbook).await?)
}

/// Write a dated line in the vet book (`robot.vetbookNote`): "reglued the
/// beak", "new feet". It moves nothing; servo swaps are not written here,
/// `robotd` sees those itself.
#[tauri::command]
pub async fn robot_vetbook_note(
    text: String,
    session: State<'_, Session>,
) -> Result<Value, String> {
    result_of(
        session
            .call(&Call::RobotVetbookNote(
                duck_ipc_proto::vetbook::VetbookNoteParams { text },
            ))
            .await?,
    )
}

/// Publish the vet book (`vetbook.share`, API v43; `listed` since v45):
/// `updaterd` uploads it to a public dataset on the Hugging Face account the
/// duck is signed in to, draws a card for it on the `microduck-vetbook` Space,
/// and answers with the card's link. `listed` also puts the duck in the
/// Space's gallery, DuckStagram; unlisted, only somebody given the link finds
/// it, and sharing unlisted takes a listed duck back out. An `updaterd` older
/// than v45 ignores `listed` and never lists. Routed over Bluetooth, on the
/// slow lane: it is a few seconds of talking to the Hub.
///
/// The answer is passed through as the robot gave it rather than read into
/// `duck_ipc_proto::VetbookShareResult`: that type is the one this app was
/// built against, and a field a newer `updaterd` adds — `pending`, a book the
/// Hub was slow to confirm — would be dropped on the way to the page.
#[tauri::command]
pub async fn vetbook_share(listed: bool, session: State<'_, Session>) -> Result<Value, String> {
    result_of(
        session
            .call(&Call::VetbookShare(duck_ipc_proto::VetbookShareParams {
                listed,
            }))
            .await?,
    )
}

/// What each slot is running, and whether config is overriding it.
#[tauri::command]
pub async fn robot_policies(session: State<'_, Session>) -> Result<PoliciesResult, String> {
    typed(session.call(&Call::RobotPolicies).await?)
}

/// Is there a newer *official* policy set? The counterpart of `os.check` for
/// gaits, and the same kind of question: it reaches the network and changes
/// nothing.
#[tauri::command]
pub async fn policy_check(session: State<'_, Session>) -> Result<PolicyCheckResult, String> {
    typed(session.call(&Call::PolicyCheck).await?)
}

/// Install the official set. `None` means whatever `policy.check` calls newest,
/// which saves a client making two calls to do the obvious thing.
///
/// **The reply is worth carrying up rather than dropping.** `reloaded` is the
/// daemon saying whether `robotd` picked the new set up: false means the files
/// are in place and the robot is still walking with the old ones, one restart
/// behind. Reported as a success with no detail, that is a screen claiming a
/// gait the robot is not running.
#[tauri::command]
pub async fn policy_install(
    version: Option<String>,
    session: State<'_, Session>,
) -> Result<PolicyInstallResult, String> {
    typed(
        session
            .call(&Call::PolicyInstall(PolicyInstallParams { version }))
            .await?,
    )
}

/// Search the Hub for somebody else's gait.
#[tauri::command]
pub async fn policy_search(
    query: String,
    session: State<'_, Session>,
) -> Result<PolicySearchResult, String> {
    typed(
        session
            .call(&Call::PolicySearch(PolicySearchParams { query }))
            .await?,
    )
}

/// Download one onto the robot, without running it.
///
/// Separate from loading it on purpose, and the split is the useful part: this
/// is where the manifest is checked and where the robot learns what the thing
/// calls itself, so a screen can show a name and a description before anybody
/// decides to put it in charge of fifteen servos.
///
/// `file` absent means "the only `.onnx` in the repo", which is what every
/// microduck policy repo published so far actually has. A repo with several is
/// a refusal naming them rather than a guess.
#[tauri::command]
pub async fn policy_fetch(
    repo: String,
    revision: Option<String>,
    file: Option<String>,
    session: State<'_, Session>,
) -> Result<PolicyFetchResult, String> {
    typed(
        session
            .call(&Call::PolicyFetch(PolicyFetchParams {
                repo,
                revision,
                file,
            }))
            .await?,
    )
}

/// Run a downloaded `.onnx` in one slot.
///
/// **Persists.** `robotd` writes the slot key into its config before queueing
/// the swap, so this is what the robot boots into — not a try-until-reboot.
/// That is deliberate and it is why the undo below exists as its own command
/// rather than as advice.
/// **A refusal comes back as a success.** `robot.loadPolicy` answers with an
/// `IntentResult`, so "policies are disabled on this robot", "not an absolute
/// path" and "already running it" are all `accepted: false` and a sentence in a
/// perfectly good reply — not JSON-RPC errors. Returned untyped, they read as a
/// call that worked, which is a screen closing the panel and refreshing to find
/// nothing changed.
///
/// **And an accepted one has not happened yet.** The daemon writes the slot to
/// config and then *queues* the swap for the control loop, which republishes
/// the slots when it has done it. A `robot.policies` sent straight afterwards
/// truthfully reports the old file. Waiting for it is the caller's job.
#[tauri::command]
pub async fn load_policy(
    slot: String,
    path: String,
    session: State<'_, Session>,
) -> Result<IntentResult, String> {
    typed(
        session
            .call(&Call::RobotLoadPolicy(LoadPolicyParams {
                slot: Some(slot),
                path: Some(path),
            }))
            .await?,
    )
}

/// Put one slot back to the mode's default.
#[tauri::command]
pub async fn reset_slot(slot: String, session: State<'_, Session>) -> Result<IntentResult, String> {
    typed(
        session
            .call(&Call::RobotLoadPolicy(LoadPolicyParams {
                slot: Some(slot),
                path: None,
            }))
            .await?,
    )
}

/// Put everything back.
///
/// Neither a slot nor a path: the protocol spells "drop every override" as the
/// empty call, which makes the undo for an afternoon of experimenting exactly
/// one tap with nothing to get right.
#[tauri::command]
pub async fn reset_all_policies(session: State<'_, Session>) -> Result<IntentResult, String> {
    typed(
        session
            .call(&Call::RobotLoadPolicy(LoadPolicyParams::default()))
            .await?,
    )
}

// ── asking the robot to do something ─────────────────────────────────────────
//
// **A skill is not teleop**, and `btd/src/route.rs` says it sat in that group
// for longer than it deserved. It is one request — "do the bow" — not fifty a
// second, so the notification budget and the latency argument that keep
// `robot.move` off the radio simply do not reach it. Nor does it need a control
// link at all: the deadman zeroes the twist by itself, so a robot with nothing
// driving it stands still and bows.

/// Everything this robot can be asked to do.
///
/// **Two lists, and a client needs both.** `skills` is the editable table, and
/// `built_in` names the ones the daemon drives itself — `ground_pick` writes a
/// scripted phase, `sit_toggle` is latched — which `robot.do` answers to but
/// which do not appear in the table. Showing only the first would hide half of
/// what a robot can do.
#[tauri::command]
pub async fn robot_skills(session: State<'_, Session>) -> Result<SkillsResult, String> {
    typed(session.call(&Call::RobotSkills).await?)
}

/// Add a downloaded policy to the skill table, or change one already in it.
///
/// **This is what a community policy is usually for, and the app had no way to
/// say it.** `docs/policy-manifest.md` is explicit: an `episodic` policy whose
/// command is constant *becomes a skill* — "every kick, the roulade, every
/// community one-shot so far" — and a slot is for a `perpetual` gait. Offering
/// only `robot.loadPolicy` meant the way to try a one-shot was to evict a gait
/// the robot needed, which is both destructive and not what the policy is.
///
/// A skill is added rather than swapped in: nothing that was there stops
/// working, `robot.do` gains a name, and [`remove_skill`] takes it away again.
///
/// The fields come from the manifest `policy.fetch` already read, so the
/// caller has them without a second request. `duration` is the one the daemon
/// insists on for a name it has not seen — a perpetual policy has no length of
/// its own and something has to choose one.
#[tauri::command]
pub async fn set_skill(
    skill: SkillParams,
    session: State<'_, Session>,
) -> Result<IntentResult, String> {
    typed(session.call(&Call::RobotSetSkill(skill)).await?)
}

/// Take a skill back out of the table.
///
/// Only ever one this robot's config added: the daemon refuses to remove what
/// the release ships, and `SkillParams::overridden` is how a client knows which
/// is which before it offers the button.
#[tauri::command]
pub async fn remove_skill(
    name: String,
    session: State<'_, Session>,
) -> Result<IntentResult, String> {
    typed(
        session
            .call(&Call::RobotRemoveSkill(SkillNameParams { name }))
            .await?,
    )
}

/// Power the joints and stand the robot up.
///
/// **The call everything else waits on.** A robot that has not been started
/// ignores every other command this transport carries, and until API v31 the
/// way to start one was to go and find the gamepad — which is the opposite of
/// what this app is for.
///
/// It is not the only way up. A duck held in its seat by the `sit_toggle`
/// latch is ended with `robot.do sit_toggle`, and `init` argues with that latch
/// rather than winning; `robot.policies` says which case this is, so the screen
/// above chooses rather than guesses.
#[tauri::command]
pub async fn robot_init(session: State<'_, Session>) -> Result<Value, String> {
    result_of(session.call(&Call::RobotInit).await?)
}

/// Reboot the servos, which is the way back from one that has tripped.
///
/// **The call that makes [`robot_init`] able to work.** A servo that has
/// latched an overload, an overheat or an electrical shock holds its own torque
/// off until it is power-cycled, and nothing else this app can send clears it —
/// so a duck with one tripped joint stands up on the others, `robot.health`
/// names the joint in its reason, and standing it up again does nothing but
/// fail the same way. Before this was routed the way out was ssh, or the
/// battery.
///
/// **It was refused over this transport until `btd` was asked to think again**,
/// beside `robot.relax`, on the reading that cycling the servo bus while the
/// robot is standing is the same fall by another route. `route.rs` now carries
/// the correction and it is worth keeping here too, because it is what decides
/// that this is a phone's call to make: that is true of the instruction and
/// wrong about the situation it is used in — a servo that has latched is
/// holding nothing already, so the call was refused exactly when the robot is
/// on the floor with a dead joint and there is nothing left to fall.
///
/// `relax` stays refused, and the asymmetry is the point: its only outcome is a
/// robot that was holding itself up and now is not, while this recovers one
/// that stopped holding itself some time ago.
///
/// **The hazard is real for the robot that *is* standing, and the screen above
/// has to state it**: torque comes off every joint before the bus is cycled.
/// The reply is `accepted`, which says the intent was taken and *not* that the
/// servos are back — the robot is limp afterwards, and [`robot_init`] is what
/// brings it up.
///
/// **Every servo, with no way to name some.** `RebootMotorsParams::default()`
/// is an empty list, which the daemon reads as all of them — what `padd`'s
/// D-pad and `duckctl reboot-motors` with no ids both send. A phone is not
/// where somebody knows it is servo 11, and it would buy nothing if it were:
/// torque goes off on every joint either way, so rebooting one leg leaves the
/// robot just as limp with the other latched servo still latched.
///
/// **A robot older than that route refuses it and says so.** No `API_VERSION`
/// moved — no method and no parameter shape changed, only which transport may
/// carry one — so there is nothing to gate on, and nothing worth gating: the
/// refusal names itself ("not available over Bluetooth"), which is the case
/// [`result_of`] surfaces verbatim rather than flattening.
#[tauri::command]
pub async fn robot_reboot_motors(session: State<'_, Session>) -> Result<IntentResult, String> {
    typed(
        session
            .call(&Call::RobotRebootMotors(RebootMotorsParams::default()))
            .await?,
    )
}

/// **Switch the drive mode**, `walk` or `roller` — `robot.setMode`, the pad's
/// held D-pad up. The robot walks home, loads the other mode's policies and
/// drives again.
///
/// The screen asks first whether the rollers are on: wheels go on in the room
/// with the duck, and a walking policy on wheels, or a rolling one on feet, is
/// a duck on the floor. **`btd` refuses it over Bluetooth until its `route.rs`
/// lets it through**, and that refusal names itself, which the screen shows.
#[tauri::command]
pub async fn robot_set_mode(
    session: State<'_, Session>,
    mode: String,
) -> Result<IntentResult, String> {
    typed(
        session
            .call(&Call::RobotSetMode(SetModeParams { mode }))
            .await?,
    )
}

/// **Put the duck to sleep** — `robot.rest`: the pad's held Select.
///
/// A driving duck sits with the sitstand policy, eases from the seat into the
/// rest pose, then has torque cut and every servo rebooted; one that cannot sit
/// is rebooted where it is. It ends limp, at rest, and standing it up again is
/// the same Wake up as after a boot. `btd` carries it (`route.rs`): it is
/// `relax`'s unannounced drop it avoids, not its outcome.
///
/// `accepted` is the sequence taken, not finished: it takes a few seconds, and
/// `robot.policies` is what says it is done. A robot older than v39 refuses the
/// method by name.
#[tauri::command]
pub async fn robot_rest(session: State<'_, Session>) -> Result<IntentResult, String> {
    typed(session.call(&Call::RobotRest).await?)
}

/// Start the policy driving, or stop it.
///
/// **The second half of what the gamepad's Start button does.** `robot.init`
/// stands the robot up; this is what makes it move afterwards, and without it a
/// robot stood up from the app answers every skill with "the policy is not
/// driving — press Start on the pad".
///
/// **`toggle`, never a state chosen here.** `padd` keeps no belief about
/// whether the policy is driving and says why: a local on/off drifts from the
/// robot's the moment anything else moves it — a relax, a shutdown, either side
/// restarting — and a stale belief turns the button into one that does nothing
/// every other press. The robot owns the state and names the one it ended in,
/// which is what the reply carries and what the screen shows.
#[tauri::command]
pub async fn robot_enable(session: State<'_, Session>) -> Result<IntentResult, String> {
    typed(
        session
            .call(&Call::RobotEnable(EnableParams {
                on: false,
                toggle: true,
            }))
            .await?,
    )
}

/// Start the policy driving. Not a toggle — this only ever starts.
///
/// **How a duck lying on the floor gets back up.** `robot.init` ramps the joints
/// to the home pose, but a duck on its side is still on its side afterwards:
/// `fallen` is read from gravity, not from the joints, so it stays true and a
/// screen keyed on it offers `init` again forever. The pad gets out of this with
/// its second Start, the enable, and `robotd` says that is the intended route —
/// enable is never refused for being down, it brings the robot up and hands it to
/// the standing policy.
///
/// Not the toggle, because the screen asking cannot be sure the policy is off: a
/// robot mid limp-fall reads `held` while still enabled, and a toggle then would
/// turn it off. `on: true` is idempotent.
#[tauri::command]
pub async fn start_driving(session: State<'_, Session>) -> Result<IntentResult, String> {
    typed(
        session
            .call(&Call::RobotEnable(EnableParams {
                on: true,
                toggle: false,
            }))
            .await?,
    )
}

/// Stop the policy driving. Not a toggle — this only ever stops.
///
/// **A stop must not be able to start anything.** `robot.enable`'s `toggle` is
/// the pad's Start and is right for a button that means "the other one", but a
/// person watching a one-shot do something alarming is not asking for the other
/// one: they are asking for it to stop, and a toggle pressed when the robot had
/// already finished would set it driving again. `on: false` with `toggle: false`
/// says the one thing.
///
/// The loop commands the robot back to its home pose on a deliberate disable —
/// the prototype's "policy DISABLED - returning to default pose" — so this ends
/// a skill mid-run rather than waiting out its duration.
///
/// Still not an emergency stop, and nothing above it may imply otherwise:
/// `robot.stop` is refused over this transport, and the backstop is the robot's
/// own deadman.
#[tauri::command]
pub async fn stop_driving(session: State<'_, Session>) -> Result<IntentResult, String> {
    typed(
        session
            .call(&Call::RobotEnable(EnableParams {
                on: false,
                toggle: false,
            }))
            .await?,
    )
}

/// Ask for one.
///
/// **The robot moves when this succeeds**, which is the whole reason the screen
/// above it says so before the tap rather than after.
///
/// `accepted: false` with a reason is an answer, not a failure — a robot whose
/// control loop is not running, or which is already mid-skill, says so. An
/// unknown name is refused with the names it does know, the same shape as a bad
/// policy slot, so a stale list in the app produces a useful sentence rather
/// than a shrug.
#[tauri::command]
pub async fn robot_do(skill: String, session: State<'_, Session>) -> Result<IntentResult, String> {
    typed(
        session
            .call(&Call::RobotDo(DoParams {
                skill,
                command: None,
            }))
            .await?,
    )
}

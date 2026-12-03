//! The radio, and nothing above it.
//!
//! Finding a robot, opening a link, chunking a line onto it, and reassembling
//! the lines that come back. Everything here is about bytes and none of it
//! knows what a method is — [`crate::session`] is the half that does.
//!
//! The split matters because the two fail differently. A link drops; a call is
//! refused. Keeping them in one place is how a refusal ends up being retried
//! and a drop ends up being reported to the user.

use std::sync::{Arc, Mutex};

use duck_ble::adv;
use duck_ble::framing::{self, Reassembler};
use duck_ble::gatt::{RPC_UUID, SERVICE_UUID};
use serde::Serialize;
use tauri_plugin_blec::models::{AdapterState, BleDevice, ScanFilter, WriteType};
use tauri_plugin_blec::{Handler, OnDisconnectHandler};
use tokio::sync::{mpsc, Mutex as AsyncMutex};

/// How long to scan before concluding no robot is in range.
///
/// `btd` advertises every 100-150 ms (`app-path-design.md` §3.4), so a robot
/// that is there is found in well under a second. The rest of this budget is
/// for the scan response carrying the name, which is a second exchange a
/// central can miss.
pub const SCAN_MS: u64 = 4000;

/// How long to wait for the radio to say it is on, before scanning anyway.
///
/// **CoreBluetooth answers `Unknown` until its manager has come up**, and on a
/// cold launch that is *after* the first screen has asked for a scan. A sweep
/// started then listens to a radio that is not on yet and honestly reports
/// nothing — which is the "tap Scan again three times" bug, and it is not a
/// bug in the scan. Waiting a moment for the adapter costs nothing when it is
/// already up, which is every case except the first.
const ADAPTER_WAIT_MS: u64 = 3000;

/// How often to ask, while waiting for it.
const ADAPTER_POLL_MS: u64 = 100;

/// One sweep at a time.
///
/// `Handler::discover` **aborts whatever scan was already running**, and the
/// aborted one's channel then closes early — so its caller returns whatever it
/// had heard so far, usually nothing, with no error to report. Two callers is
/// not hypothetical: the picker scans on arrival while the session may still be
/// scanning for an address it was asked to connect to. So the second waits for
/// the first instead of cutting it short and getting an empty list for it.
static SWEEPING: AsyncMutex<()> = AsyncMutex::const_new(());

/// Addresses known to be a robot's *busy echo*, for the life of the process.
///
/// While a central is connected, `btd` swaps its advertisement for a
/// non-connectable broadcast from another address (`btd/src/bluez.rs`, "Why a
/// busy robot advertises a broadcast"). macOS lists that as a second
/// peripheral with the robot's name — and **keeps listing it**: btleplug's
/// `peripherals()` is every peripheral seen since the app started, with its
/// last advertisement, and `blec` builds each sweep from it. So the echo is in
/// every sweep afterwards, robot free or not, and a tap on it connects to
/// nothing for as long as the connect budget lasts.
///
/// It can only be heard while this app is connected to the robot. But a
/// sweep reports what it heard when it *ends*, so one that started connected
/// and ended after letting go lists both with nobody connected — measured.
/// What does tell them apart is that the robot is an address this app has
/// **connected to**, and the echo is one it never has: see [`REACHED`].
static ECHOES: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Addresses this process has opened a link to. A robot's address, by
/// construction — an echo takes no connections.
static REACHED: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// `(advertised name, first name)` for every robot whose extended twin carried
/// its first name, in any sweep this process made.
///
/// Kept across sweeps because only the twin carries it, and a sweep can end
/// before the twin is heard: on a Mac it arrives 3 to 10 s into a scan, and a
/// sweep is four. By advertised name, so the legacy advertisement — a device of
/// its own on Android — gets it too.
static FIRST_NAMES: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

/// Note the first names this sweep heard, and lend them to every sighting of
/// the same advertised name that did not carry one.
fn with_first_names(mut seen: Vec<Advertised>) -> Vec<Advertised> {
    let mut known = FIRST_NAMES.lock().unwrap();
    for d in seen.iter().filter(|d| !d.name.is_empty()) {
        let Some(first) = &d.first_name else { continue };
        match known.iter_mut().find(|(name, _)| *name == d.name) {
            Some((_, held)) if held == first => {}
            Some((_, held)) => *held = first.clone(),
            None => {
                tracing::info!(name = %d.name, first_name = %first, "first name heard");
                known.push((d.name.clone(), first.clone()));
            }
        }
    }
    for d in seen.iter_mut().filter(|d| d.first_name.is_none()) {
        d.first_name = known
            .iter()
            .find(|(name, _)| *name == d.name)
            .map(|(_, first)| first.clone());
    }
    seen
}

/// Note that a link to `address` opened.
pub fn reached(address: &str) {
    let mut reached = REACHED.lock().unwrap();
    if !reached.iter().any(|a| a == address) {
        reached.push(address.to_owned());
    }
}

/// Note the echoes in one sweep, and drop every echo ever noted.
///
/// A same-name sighting is an echo when the other one is connected now or
/// has been connected to, and it never has. Two sightings neither of which
/// was ever reached stay as they are: there is nothing yet to tell them by.
fn without_echoes(mut seen: Vec<Advertised>) -> Vec<Advertised> {
    // This board's legacy advertising path cannot accept CSA#2 connections from iOS.
    // Prefer its explicitly marked, connectable extended twin before address/name matching.
    // Historical reachability must not turn a newly advertised extended twin into an echo.
    let extended_names: Vec<String> = seen
        .iter()
        .filter(|d| d.extended && !d.busy && !d.name.is_empty())
        .map(|d| d.name.clone())
        .collect();
    seen.retain(|d| d.extended || d.busy || !extended_names.contains(&d.name));
    let reached = REACHED.lock().unwrap();
    let is_robot = |d: &Advertised| d.connected || reached.contains(&d.address);
    let mut echoes = ECHOES.lock().unwrap();
    echoes.retain(|address| !seen.iter().any(|d| d.extended && &d.address == address));
    for busy in seen.iter().filter(|d| d.busy) {
        if !echoes.contains(&busy.address) {
            echoes.push(busy.address.clone());
        }
    }
    for robot in seen.iter().filter(|d| is_robot(d) && d.plausible()) {
        for echo in seen.iter() {
            if !is_robot(echo)
                && !echo.extended
                && echo.name == robot.name
                && !robot.name.is_empty()
                && !echoes.contains(&echo.address)
            {
                tracing::info!(address = %echo.address, name = %echo.name, "a busy echo; ignored from now on");
                echoes.push(echo.address.clone());
            }
        }
    }
    // **The echo carries the address the robot no longer does.** While a
    // central is connected the robot advertises only from the echo's address,
    // and connecting re-registers the peripheral with `blec`, which starts it
    // with no advertisement data — so the robot's own entry has no IPv4 and
    // read as "no wifi" right after being opened. Lend it before dropping it.
    let lent: Vec<(String, String)> = seen
        .iter()
        .filter(|d| echoes.contains(&d.address))
        .filter_map(|d| Some((d.name.clone(), d.ipv4.clone()?)))
        .collect();
    for d in seen.iter_mut().filter(|d| d.ipv4.is_none() && is_robot(d)) {
        if let Some((_, ip)) = lent.iter().find(|(name, _)| *name == d.name) {
            d.ipv4 = Some(ip.clone());
        }
    }
    seen.retain(|d| !echoes.contains(&d.address));
    seen
}

/// The ATT floor, and the chunk size until a link says otherwise.
const FLOOR_MTU: usize = 20;

/// Bytes of ATT header that are not payload.
const ATT_HEADER: usize = 3;

/// A robot as an advertisement describes it, before anything has connected.
///
/// Everything here is knowable without a link, which is the point: the first
/// screen is a list, and a list that costs a bond and a PIN per row is not one.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Advertised {
    /// Internal filter: a busy broadcast is not a GATT connection target.
    #[serde(skip)]
    pub busy: bool,
    #[serde(skip)]
    pub extended: bool,
    pub address: String,
    pub name: String,
    pub rssi: Option<i16>,
    /// Whether the advertisement named our service. The authoritative identity
    /// test is "serves our characteristic", and that is knowable only after
    /// connecting — this is the strongest evidence available before.
    pub serves_us: bool,
    pub bonded: bool,
    /// The IPv4 the advertisement carries, or `None` from a robot with no
    /// network.
    ///
    /// Every robot this app supports broadcasts the field, so an empty one
    /// means "not on a network" and nothing else — the older reading, "a
    /// release from before the field existed", belongs to robots this app
    /// refuses anyway.
    pub ipv4: Option<String>,
    /// The name on the robot's label — the id in its setup code — when its
    /// extended twin carried one, in this sweep or an earlier one. Differs from
    /// `name` once the robot has been renamed.
    pub first_name: Option<String>,
    /// Whether this computer is connected to it right now. Needed to tell a
    /// robot from its own echo: while a central is connected, `btd` switches
    /// to an advertisement that does not take connections, which macOS lists
    /// as a second device with the same name. The connected one is the robot.
    pub connected: bool,
}

impl Advertised {
    fn from(dev: &BleDevice) -> Self {
        // **The robot's own decoder**, not one written here. `duck_ble::adv`
        // says why in its header: the robot encodes with `address_data` and a
        // client decodes with `address_in`, so the two halves cannot disagree
        // about the layout — and a decoder written separately in the client
        // would agree only with itself. This app had one until the crate
        // existed to take it away.
        let ipv4 = adv::address_in(&dev.manufacturer_data).map(|a| a.to_string());
        Self {
            busy: adv::is_busy(&dev.manufacturer_data),
            extended: adv::is_extended(&dev.manufacturer_data),
            address: dev.address.clone(),
            name: dev.name.clone(),
            rssi: dev.rssi,
            serves_us: dev.services.contains(&SERVICE_UUID),
            bonded: dev.is_bonded,
            ipv4,
            first_name: adv::first_name_in(&dev.service_data),
            connected: dev.is_connected,
        }
    }

    /// Is this plausibly one of ours?
    ///
    /// The advertised service is the strong signal. The name is the weak one
    /// and is needed anyway: the name travels in the **scan response**, and a
    /// central can miss that exchange — so a robot reported with neither is a
    /// plausible robot rather than something to filter out (§8.2). We keep the
    /// weak tier rather than the missing one, and let connecting decide.
    pub fn plausible(&self) -> bool {
        self.serves_us || self.name.starts_with("duck-")
    }
}

/// Everything the scan saw, ours first and strongest signal first within that.
///
/// **Unfiltered, deliberately.** `app-path-design.md` §3.3: a filtered scan on
/// CoreBluetooth returns only peripherals matching the filter, and a later
/// lookup by identifier can then match nothing else. The Reachy Mini app's scan
/// core arrived at the same rule independently.
pub async fn scan(handler: &'static Handler) -> Result<Vec<Advertised>, String> {
    let _one_at_a_time = SWEEPING.lock().await;
    permission_ready().await?;
    radio_ready(handler).await?;

    let (tx, mut rx) = mpsc::channel::<Vec<BleDevice>>(16);
    handler
        .discover(Some(tx), SCAN_MS, ScanFilter::None, false)
        .await
        .map_err(|e| {
            crate::say::with_detail(
                "Could not look for ducks over Bluetooth. Turn Bluetooth off and on again, then \
                 try again.",
                e,
            )
        })?;

    // Each tick carries the whole cumulative list, so the last one is the
    // answer rather than something to accumulate.
    let mut devices: Vec<BleDevice> = Vec::new();
    while let Some(batch) = rx.recv().await {
        devices = batch;
    }

    let mut seen = with_first_names(without_echoes(
        devices.iter().map(Advertised::from).collect(),
    ));
    for d in seen.iter().filter(|d| d.plausible()) {
        tracing::debug!(
            address = %d.address, name = %d.name, connected = d.connected,
            ipv4 = ?d.ipv4, first_name = ?d.first_name, extended = d.extended,
            rssi = ?d.rssi, "heard"
        );
    }
    // RSSI is a sort key and never identity — signal through a body or a table
    // reorders robots freely (§8.2). Sorting by it is exactly what it is for.
    seen.sort_by_key(|d| {
        (
            !d.plausible(),
            std::cmp::Reverse(d.rssi.unwrap_or(i16::MIN)),
        )
    });
    Ok(seen)
}

/// Ask for the radio, on the platform that makes you ask at runtime.
///
/// Android 12 moved scanning and connecting behind `BLUETOOTH_SCAN` and
/// `BLUETOOTH_CONNECT`, which are runtime grants: the manifest entries
/// `tauri-plugin-blec` merges into the app only make them *askable*. Nothing
/// asks on its own, and until something does the plugin's Kotlin side refuses
/// every sweep with `start_scan: Missing bluetooth permission!` — which is what
/// a first run on a phone reported, with the radio on and the robot in the room.
///
/// This is the app's one place to ask, and `sweep` is where it belongs because
/// every path here that touches the radio begins with a sweep: the picker
/// scans, and a resume scans for its remembered address before connecting to
/// it. `Handler::connect` would otherwise be a second place to ask, on a
/// peripheral no scan could have found.
///
/// `check_permissions` is `Ok(true)` off Android, so iOS and desktop pay a
/// function call for this. `true` is `ask_if_denied`: on a refusal the plugin
/// opens the app's own settings page behind a toast, which is worth having
/// because android shows the dialog once and silently denies afterwards —
/// settings is the only place that decision can be undone.
/// When asking for the Bluetooth permission itself fails, rather than being refused.
const PERMISSION_FAILED: &str =
    "Could not ask for permission to use Bluetooth. Check microduck is allowed Bluetooth (or \
     Nearby devices) in the phone's settings.";

async fn permission_ready() -> Result<(), String> {
    // The call blocks until the dialog is answered, which is as long as the
    // user takes to notice it. `spawn_blocking` so that is not a runtime
    // worker, and a sweep on a phone is already a four-second affair.
    let granted = tokio::task::spawn_blocking(|| tauri_plugin_blec::check_permissions(true))
        .await
        .map_err(|e| crate::say::with_detail(PERMISSION_FAILED, e))?
        .map_err(|e| crate::say::with_detail(PERMISSION_FAILED, e))?;
    if granted {
        return Ok(());
    }
    let refused = "microduck needs the Nearby devices permission to find your robot. \
                   Its settings page is open — grant it there, then scan again.";
    Err(refused.into())
}

/// Wait for the radio, and say so when it is off rather than reporting silence.
///
/// `Unknown` after the wait is not an error: it is a stack that has not said,
/// and sweeping a radio that turns out to be off costs four seconds and reports
/// the same nothing it would have anyway. `Off` is different — it is an answer,
/// and one the user can act on.
async fn radio_ready(handler: &'static Handler) -> Result<(), String> {
    for _ in 0..(ADAPTER_WAIT_MS / ADAPTER_POLL_MS) {
        match handler.get_adapter_state().await {
            AdapterState::On => return Ok(()),
            AdapterState::Off => {
                return Err("Bluetooth is off. Turn it on to find your robot.".into())
            }
            AdapterState::Unknown => {
                tokio::time::sleep(std::time::Duration::from_millis(ADAPTER_POLL_MS)).await;
            }
        }
    }
    Ok(())
}

/// An open link: connected, subscribed, and delivering reassembled lines.
pub struct Link {
    handler: &'static Handler,
    /// Payload bytes per write, from the MTU this link negotiated.
    pub chunk: usize,
    /// The ATT MTU as reported, kept for diagnostics — it is the number
    /// `app-path-design.md` §3.6 is about.
    pub mtu: u16,
}

impl Link {
    /// Connect, subscribe, and start reassembling.
    ///
    /// Does **not** authenticate: that is the session's job, because it is the
    /// thing that has to be redone after every reconnect and this type has no
    /// idea one happened.
    /// Returns the link and the stream of lines it will deliver. They are
    /// separate because a writer and the pump that dispatches replies are
    /// different owners with different lifetimes — the pump reads until the
    /// link dies, while callers keep writing to it throughout.
    pub async fn open(
        handler: &'static Handler,
        address: &str,
        on_drop: impl FnOnce() + Send + 'static,
    ) -> Result<(Self, mpsc::UnboundedReceiver<String>), String> {
        handler
            .connect(address, OnDisconnectHandler::from_sync(on_drop), false)
            .await
            .map_err(|e| e.to_string())?;

        let (chunk_tx, chunk_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        // `Option` so the sender is dropped when the subscription outlives the
        // link: a callback holding a live sender forever would keep the
        // reassembler task alive across reconnects.
        let sink = Arc::new(Mutex::new(Some(chunk_tx)));
        handler
            .subscribe(RPC_UUID, None, move |data: Vec<u8>| {
                if let Some(tx) = sink.lock().unwrap().as_ref() {
                    let _ = tx.send(data);
                }
            })
            .await
            .map_err(|e| e.to_string())?;

        let mtu = handler.mtu().await.unwrap_or(FLOOR_MTU as u16);
        let chunk = usize::from(mtu).saturating_sub(ATT_HEADER).max(FLOOR_MTU);

        Ok((
            Self {
                handler,
                chunk,
                mtu,
            },
            spawn_reassembler(chunk_rx),
        ))
    }

    /// Write one NDJSON line, chunked for this link.
    ///
    /// `WithResponse` rather than the unacknowledged form: a refusal has to be
    /// visible, which is the same reason `duckctl` uses it. `btd` accepts both.
    pub async fn write_line(&self, line: &str) -> Result<(), String> {
        for chunk in framing::chunks(line, self.chunk) {
            self.handler
                .send_data(RPC_UUID, None, &chunk, WriteType::WithResponse)
                .await
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub async fn close(&self) {
        // After an authentication failure BlueZ can retain the CCC subscription while Android
        // keeps the bonded physical link alive. Reset it explicitly so the next subscribe starts
        // a fresh robot session instead of writing into an abandoned notification subscription.
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            self.handler.unsubscribe(RPC_UUID),
        )
        .await;
        let _ = self.handler.disconnect().await;
    }
}

/// Turn a stream of notification chunks into a stream of lines.
///
/// A task rather than reassembling inline, because a reply may span many
/// notifications and the caller is waiting on a line, not on bytes. A framing
/// error ends the stream: the reassembler's state is no longer trustworthy and
/// the honest response is to make the link look dead, which is a case the
/// session already handles.
fn spawn_reassembler(
    mut chunks: mpsc::UnboundedReceiver<Vec<u8>>,
) -> mpsc::UnboundedReceiver<String> {
    let (tx, rx) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let mut reassembler = Reassembler::for_replies();
        while let Some(chunk) = chunks.recv().await {
            match reassembler.push(&chunk) {
                Ok(lines) => {
                    for line in lines {
                        if tx.send(line).is_err() {
                            return;
                        }
                    }
                }
                Err(_) => return,
            }
        }
    });
    rx
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A first name heard in one sweep names the robot in a later sweep that
    /// missed its twin, and on its legacy sighting in the same sweep.
    #[test]
    fn a_first_name_outlives_the_sweep_that_heard_it() {
        let sighting = |address: &str, first: Option<&str>| Advertised {
            name: "first-name-test".into(),
            first_name: first.map(str::to_owned),
            ..heard(address, false)
        };
        let one = with_first_names(vec![
            sighting("twin", Some("duck-7bf7")),
            sighting("legacy", None),
        ]);
        assert!(one
            .iter()
            .all(|d| d.first_name.as_deref() == Some("duck-7bf7")));
        let later = with_first_names(vec![sighting("legacy", None)]);
        assert_eq!(later[0].first_name.as_deref(), Some("duck-7bf7"));
    }

    fn heard(address: &str, connected: bool) -> Advertised {
        Advertised {
            busy: false,
            extended: false,
            address: address.into(),
            name: "echo-test".into(),
            rssi: Some(-50),
            serves_us: true,
            bonded: false,
            ipv4: None,
            first_name: None,
            connected,
        }
    }

    #[test]
    fn a_busy_broadcast_is_not_offered_to_a_fresh_app_as_a_pairing_target() {
        let mut busy = heard("explicit-busy-echo", false);
        busy.busy = true;
        assert!(without_echoes(vec![busy]).is_empty());
    }

    #[test]
    fn a_connectable_extended_twin_wins_over_a_previously_reached_legacy_address() {
        reached("old-legacy-path");
        let mut legacy = heard("old-legacy-path", false);
        legacy.name = "extended-recovery-test".into();
        let mut extended = heard("new-extended-path", false);
        extended.name = legacy.name.clone();
        extended.extended = true;
        let seen = without_echoes(vec![legacy, extended]);
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].address, "new-extended-path");
    }

    /// Recognised while connected, and still left out once the robot is free
    /// and the stale listing is all that remains of it.
    /// The sweep that heard the echo ended after the link was let go, so
    /// nothing in it is connected: the robot is told by having been reached.
    #[test]
    fn an_echo_is_told_from_the_robot_it_was_reached_at() {
        reached("ROBOT2");
        let mut robot = heard("ROBOT2", false);
        robot.name = "echo-test-2".into();
        let mut echo = heard("ECHO2", false);
        echo.name = "echo-test-2".into();
        let seen = without_echoes(vec![echo, robot]);
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].address, "ROBOT2");
    }

    /// Connected, the robot's own entry has no advertisement; its echo has
    /// the address, and lends it before it is dropped.
    #[test]
    fn a_dropped_echo_lends_its_address_to_the_robot() {
        let mut robot = heard("ROBOT3", true);
        robot.name = "echo-test-3".into();
        let mut echo = heard("ECHO3", false);
        echo.name = "echo-test-3".into();
        echo.ipv4 = Some("192.168.0.35".into());
        let seen = without_echoes(vec![robot, echo]);
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].ipv4.as_deref(), Some("192.168.0.35"));
    }

    #[test]
    fn a_busy_echo_is_dropped_now_and_later() {
        let now = without_echoes(vec![heard("ROBOT", true), heard("ECHO", false)]);
        assert_eq!(now.len(), 1);
        assert_eq!(now[0].address, "ROBOT");

        let later = without_echoes(vec![heard("ROBOT", false), heard("ECHO", false)]);
        assert_eq!(later.len(), 1);
        assert_eq!(later[0].address, "ROBOT");
    }
}

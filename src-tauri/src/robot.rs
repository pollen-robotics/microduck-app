//! The robot, over BLE, from Rust.
//!
//! **This is the spike** (`mobile-app.md` §6): one pass of scan → connect →
//! subscribe → `hello` → `system.authenticate` → `system.info`, on a real
//! phone, reporting what it saw at every step. It exists to answer four
//! questions about the transport before any screen is designed, and it is
//! meant to be thrown away once they are answered.
//!
//! What it is *not* is a session layer. §4 is clear that the app's actual core
//! is the thing that reconnects and re-authenticates silently underneath every
//! screen, and none of that is here: this connects once, asks three questions
//! and lets go.
//!
//! The one thing worth keeping from it is the shape — **the webview never sees
//! a robot reply.** It calls a command that returns a typed struct. Every byte
//! of protocol is parsed here, by code the robot's own crates define.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use btd::framing::{self, Reassembler};
use btd::gatt::{RPC_UUID, SERVICE_UUID};
use serde::Serialize;
use tauri_plugin_blec::models::{BleDevice, ScanFilter, WriteType};
use tauri_plugin_blec::OnDisconnectHandler;
use tokio::sync::mpsc;

/// The factory PIN, public in the daemon repository and shared by every board.
///
/// Sent silently rather than typed: `mobile-app.md` §8 has the argument, and it
/// turns on the PIN being worth nothing until there is a per-robot one to
/// print. A screen asking for a secret that protects nothing is friction in the
/// one flow where friction costs most.
const PIN: &str = "000000";

/// How long a reply may take before the step is called failed.
///
/// Generous on purpose. A spike that reports "timed out" when the robot was
/// merely slow has answered the wrong question.
const REPLY_TIMEOUT: Duration = Duration::from_secs(15);

/// How long to scan before giving up on finding a robot.
///
/// `btd` advertises every 100-150 ms (`app-path-design.md` §3.4), so anything
/// past a couple of seconds is a robot that is not there.
const SCAN_MS: u64 = 6000;

/// Write chunk size, which is **not** the MTU.
///
/// 20 bytes is the ATT floor and always safe; `duckctl` writes the same. It
/// costs nothing to be conservative here because the robot reads the
/// *negotiated* MTU off the write regardless of how much of it we fill, and
/// sizes its own replies from that (`app-path-design.md` §3.6). So small writes
/// still buy large answers.
const WRITE_CHUNK: usize = 20;

/// One step of the probe, as the UI shows it.
#[derive(Debug, Serialize)]
pub struct Step {
    pub name: String,
    pub ok: bool,
    /// The reply, an error, or whatever the step has to say for itself.
    pub detail: String,
    pub millis: u128,
}

/// What one run of the spike learned.
#[derive(Debug, Serialize, Default)]
pub struct Probe {
    pub steps: Vec<Step>,
    /// Every device the unfiltered scan returned, so a robot that was missed is
    /// visibly missed rather than silently absent (§3.3).
    pub seen: Vec<Seen>,
    /// The robot we picked, if any.
    pub robot: Option<Seen>,
    /// **One of the four questions.** What the link actually negotiated, which
    /// §3.6 measured from a Mac and never from a phone.
    pub mtu: Option<u16>,
}

/// A device the scan returned, reduced to what discrimination needs.
#[derive(Debug, Clone, Serialize)]
pub struct Seen {
    pub address: String,
    pub name: String,
    pub rssi: Option<i16>,
    pub serves_us: bool,
    pub bonded: bool,
    /// The IPv4 the advertisement carries under company id `0xFFFF`
    /// (`app-path-design.md` §8.2), or `None` on a release from before it
    /// existed. `0.0.0.0` means a robot with no network, which is a different
    /// thing and deliberately not collapsed into `None`.
    pub ipv4: Option<String>,
}

/// Manufacturer-data company id the advertisement's IPv4 travels under.
///
/// The id the Bluetooth SIG reserves for internal and interoperability testing.
/// Anyone may use it, so **this is not an identity check** — it is read only
/// from a device that also advertised [`SERVICE_UUID`], which is.
const COMPANY_ID: u16 = 0xFFFF;

impl Seen {
    fn from(dev: &BleDevice) -> Self {
        let ipv4 = dev
            .manufacturer_data
            .get(&COMPANY_ID)
            .filter(|bytes| bytes.len() == 4)
            .map(|b| format!("{}.{}.{}.{}", b[0], b[1], b[2], b[3]));
        Self {
            address: dev.address.clone(),
            name: dev.name.clone(),
            rssi: dev.rssi,
            serves_us: dev.services.contains(&SERVICE_UUID),
            bonded: dev.is_bonded,
            ipv4,
        }
    }
}

/// Run the spike once.
pub async fn probe() -> Probe {
    let mut out = Probe::default();
    let handler = match tauri_plugin_blec::get_handler() {
        Ok(h) => h,
        Err(e) => {
            out.steps.push(failed("get handler", e.to_string(), 0));
            return out;
        }
    };

    // ── scan ────────────────────────────────────────────────────────────────
    //
    // **Unfiltered, deliberately.** `app-path-design.md` §3.3: a filtered scan
    // on CoreBluetooth returns only peripherals matching the filter, and a
    // later lookup by identifier can then only match what that scan already
    // returned. The Reachy Mini app's scan core arrived at the same rule
    // independently, which is the evidence it is real.
    let started = std::time::Instant::now();
    let (tx, mut rx) = mpsc::channel::<Vec<BleDevice>>(16);
    if let Err(e) = handler.discover(Some(tx), SCAN_MS, ScanFilter::None, false).await {
        out.steps
            .push(failed("scan", e.to_string(), started.elapsed().as_millis()));
        return out;
    }

    let mut devices: Vec<BleDevice> = Vec::new();
    while let Some(batch) = rx.recv().await {
        devices = batch;
    }
    out.seen = devices.iter().map(Seen::from).collect();
    out.steps.push(ok(
        "scan",
        format!("{} devices", out.seen.len()),
        started.elapsed().as_millis(),
    ));

    // Strongest evidence first, per §3.3: the advertised service UUID, then a
    // name we recognise. "Serves our characteristic" is the only authoritative
    // test and is knowable solely after connecting, which is what the rest of
    // this function is.
    let Some(robot) = devices
        .iter()
        .find(|d| d.services.contains(&SERVICE_UUID))
        .or_else(|| devices.iter().find(|d| d.name.starts_with("duck-")))
    else {
        out.steps.push(failed(
            "pick a robot",
            "nothing advertised our service or a duck- name".into(),
            0,
        ));
        return out;
    };
    let picked = Seen::from(robot);
    out.steps.push(ok(
        "pick a robot",
        format!("{} ({})", picked.name, picked.address),
        0,
    ));
    let address = robot.address.clone();
    out.robot = Some(picked);

    // ── connect ─────────────────────────────────────────────────────────────
    let started = std::time::Instant::now();
    // A drop while the app is backgrounded is expected rather than a fault —
    // iOS tears the GATT link down. The spike only notes it; §4's session layer
    // is what will act on it.
    let on_disconnect = OnDisconnectHandler::from_sync(|| {});
    if let Err(e) = handler.connect(&address, on_disconnect, false).await {
        out.steps
            .push(failed("connect", e.to_string(), started.elapsed().as_millis()));
        return out;
    }
    out.steps
        .push(ok("connect", "linked".into(), started.elapsed().as_millis()));

    // ── subscribe ───────────────────────────────────────────────────────────
    //
    // One characteristic that reads, writes and notifies (§3). **One of the
    // four questions** is whether a phone stack is happy with that; nRF Connect
    // finds it odd-looking on a laptop, and a refusal here would be the real
    // cost rather than the cosmetic one.
    let started = std::time::Instant::now();
    let (chunk_tx, mut chunks) = mpsc::unbounded_channel::<Vec<u8>>();
    let sink = Arc::new(Mutex::new(Some(chunk_tx)));
    let subscribed = handler
        .subscribe(RPC_UUID, None, move |data: Vec<u8>| {
            if let Some(tx) = sink.lock().unwrap().as_ref() {
                let _ = tx.send(data);
            }
        })
        .await;
    if let Err(e) = subscribed {
        out.steps
            .push(failed("subscribe", e.to_string(), started.elapsed().as_millis()));
        return out;
    }
    out.steps
        .push(ok("subscribe", "notifying".into(), started.elapsed().as_millis()));

    // The MTU, read once the link is up. Asked here rather than at the end
    // because a step after it may fail and this is a question worth an answer
    // either way.
    out.mtu = handler.mtu().await.ok();

    // ── the three calls ─────────────────────────────────────────────────────
    //
    // `hello` first because it is the version handshake, then the PIN, then the
    // one read that proves the routed subset actually answers. Ids are 1, 2, 3:
    // JSON-RPC matches replies to requests by construction, which is why none of
    // the Reachy Mini transport's stale-backlog machinery is reachable here (§3).
    let mut reassembler = Reassembler::for_replies();

    let hello = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "hello",
        "params": { "api_version": duck_ipc_proto::API_VERSION },
    });
    call(handler, &mut chunks, &mut reassembler, "hello", &hello, &mut out).await;

    // The PIN is redacted from the step's detail, because a UI is a log too.
    let auth = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "system.authenticate",
        "params": { "pin": PIN },
    });
    let authed = call(
        handler,
        &mut chunks,
        &mut reassembler,
        "system.authenticate",
        &auth,
        &mut out,
    )
    .await;

    // Refused before authentication, so asking it after is what proves the
    // session gate opened rather than that the link works.
    if authed {
        let info = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "system.info",
            "params": {},
        });
        call(
            handler,
            &mut chunks,
            &mut reassembler,
            "system.info",
            &info,
            &mut out,
        )
        .await;
    }

    let _ = handler.disconnect().await;
    out
}

/// Write one request, chunked, and wait for one reply line.
///
/// Returns whether the call produced a `result` rather than an `error`, which
/// is all the spike needs to decide whether to keep going.
async fn call(
    handler: &'static tauri_plugin_blec::Handler,
    chunks: &mut mpsc::UnboundedReceiver<Vec<u8>>,
    reassembler: &mut Reassembler,
    name: &str,
    request: &serde_json::Value,
    out: &mut Probe,
) -> bool {
    let started = std::time::Instant::now();
    let line = match serde_json::to_string(request) {
        Ok(l) => l,
        Err(e) => {
            out.steps.push(failed(name, e.to_string(), 0));
            return false;
        }
    };

    // `WithResponse` rather than the unacknowledged form: a spike wants a
    // refusal to be visible, which is the same reason `duckctl` uses it.
    for chunk in framing::chunks(&line, WRITE_CHUNK) {
        if let Err(e) = handler
            .send_data(RPC_UUID, None, &chunk, WriteType::WithResponse)
            .await
        {
            out.steps
                .push(failed(name, e.to_string(), started.elapsed().as_millis()));
            return false;
        }
    }

    let reply = tokio::time::timeout(REPLY_TIMEOUT, async {
        loop {
            let chunk = chunks.recv().await?;
            match reassembler.push(&chunk) {
                Ok(lines) => {
                    if let Some(line) = lines.into_iter().next() {
                        return Some(Ok(line));
                    }
                }
                Err(e) => return Some(Err(e.to_string())),
            }
        }
    })
    .await;

    let millis = started.elapsed().as_millis();
    match reply {
        Err(_) => {
            out.steps
                .push(failed(name, "no reply within the deadline".into(), millis));
            false
        }
        Ok(None) => {
            out.steps
                .push(failed(name, "notifications ended".into(), millis));
            false
        }
        Ok(Some(Err(e))) => {
            out.steps.push(failed(name, e, millis));
            false
        }
        Ok(Some(Ok(line))) => {
            let is_error = serde_json::from_str::<serde_json::Value>(&line)
                .map(|v| v.get("error").is_some())
                .unwrap_or(true);
            out.steps.push(Step {
                name: name.into(),
                ok: !is_error,
                detail: line,
                millis,
            });
            !is_error
        }
    }
}

fn ok(name: &str, detail: String, millis: u128) -> Step {
    Step { name: name.into(), ok: true, detail, millis }
}

fn failed(name: &str, detail: String, millis: u128) -> Step {
    Step { name: name.into(), ok: false, detail, millis }
}

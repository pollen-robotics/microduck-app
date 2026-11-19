//! The wifi lane: **Bluetooth's rules, over wifi** (`btd/src/lane.rs`).
//!
//! A robot with a setup code (secure mode) also answers on its gateway's
//! port 9444: the same Noise handshake as the media gateway, then a plain
//! line-per-call JSON-RPC stream into a `btd` session — the same route table
//! as the radio, so nothing here decides what is allowed. What it changes is
//! speed (a photo is one burst instead of hundreds of 20-byte notifications)
//! and reach (anywhere on the robot's network).
//!
//! **An optimisation, never a dependency.** [`WifiLane::call`] answers `None`
//! whenever it cannot carry a call — no address learned yet, no setup code, a
//! robot without the lane (the port refuses), a gateway in front of an older
//! `btd` (closes after the handshake), a lane that died — and the session
//! sends it over Bluetooth as before. A failed open is not retried for
//! [`RETRY_AFTER`], so a robot without the lane costs one refused connect a
//! minute, not one per call.
//!
//! **What never rides it**, decided by the session (`Session::call`):
//! calls that change the robot (`Lane::Operation`: a wifi join, an update),
//! where a lane dropped mid-call must not turn into the same call sent twice
//! over Bluetooth; streams; and `system.info`, which is the app's renewal of
//! the Bluetooth lease and so has to cross the radio.
//!
//! **Never the first local-network connection on a phone.** On iOS the first
//! one raises the system's Local Network prompt, and on Android 17 a phone
//! without the permission drops it silently — neither may come from a quack
//! on the home screen. So on a phone the lane waits until this run has
//! proven the network is open to it: a secure media tunnel authenticated
//! (Drive, or the hidden video fallback), which [`allow`] records.
//!
//! **Proven once, remembered.** The system keeps its answer across launches,
//! so the app keeps the proof too: [`allow`] leaves a marker in the app's data
//! folder and [`init`] reads it at start, so the lane is there from the first
//! quack of every later run. Only a fresh install waits for Drive. A
//! permission withdrawn later in the system settings costs what a robot
//! without the lane costs: one failed open, then Bluetooth for a minute.
//!
//! **Where the robot is** is learned passively: every `net.status` answer
//! that passes through the session carries `ip4`, and home asks it on open.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use duck_auth::tcp;
use duck_ipc_proto::{Call, Id, Request};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, WriteHalf};
use tokio::net::TcpStream;
use tokio::sync::{oneshot, Mutex as AsyncMutex};

/// Set once a LAN connection to the robot has worked in this run.
static ALLOWED: AtomicBool = AtomicBool::new(!cfg!(mobile));

/// Where [`allow`] leaves its proof for the next run.
static MARKER: OnceLock<PathBuf> = OnceLock::new();
const MARKER_NAME: &str = "local-network-ok";

/// At start, with the app's data folder: a network proven open in an earlier
/// run is open now.
pub fn init(data_dir: Option<PathBuf>) {
    let Some(dir) = data_dir else { return };
    let marker = dir.join(MARKER_NAME);
    if marker.is_file() {
        ALLOWED.store(true, Ordering::Relaxed);
    }
    let _ = MARKER.set(marker);
}

/// The phone has reached the robot over the LAN: permission granted, network
/// open. From now on the lane may be tried, in this run and the next ones.
pub fn allow() {
    if ALLOWED.swap(true, Ordering::Relaxed) {
        return;
    }
    if let Some(marker) = MARKER.get() {
        if let Err(error) = remember(marker) {
            tracing::warn!(%error, "could not remember the local network for the next run");
        }
    }
}

fn remember(marker: &std::path::Path) -> std::io::Result<()> {
    if let Some(dir) = marker.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(marker, b"")
}

/// `duck-gateway`'s second door.
pub const LANE_PORT: u16 = 9444;
/// After a failed open, Bluetooth only, for this long.
const RETRY_AFTER: Duration = Duration::from_secs(60);
const CONNECT: Duration = Duration::from_secs(3);
const HANDSHAKE: Duration = Duration::from_secs(5);
/// Plenty for a photo chunk's line; the duplex is only the plaintext buffer.
const PIPE: usize = 256 * 1024;

struct Open {
    write: WriteHalf<DuplexStream>,
    alive: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct WifiLane {
    open: AsyncMutex<Option<Open>>,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>,
    next_id: AtomicU64,
    ip: Mutex<Option<IpAddr>>,
    retry_after: Mutex<Option<Instant>>,
}

impl WifiLane {
    /// The robot's address, from a `net.status` answer. A new address is a
    /// new path: the old lane goes.
    pub async fn learn_ip(&self, ip: Option<IpAddr>) {
        let changed = {
            let mut known = self.ip.lock().unwrap();
            let changed = *known != ip;
            *known = ip;
            changed
        };
        if changed {
            *self.retry_after.lock().unwrap() = None;
            self.close().await;
        }
    }

    /// Another robot, or none: forget everything.
    pub async fn forget(&self) {
        *self.ip.lock().unwrap() = None;
        *self.retry_after.lock().unwrap() = None;
        self.close().await;
    }

    async fn close(&self) {
        if let Some(mut open) = self.open.lock().await.take() {
            open.alive.store(false, Ordering::Relaxed);
            let _ = open.write.shutdown().await;
        }
        self.pending.lock().unwrap().clear();
    }

    /// Carry one call, or `None` to say "use Bluetooth".
    pub async fn call(
        &self,
        call: &Call,
        credential: Option<(String, [u8; 32])>,
        budget: Duration,
    ) -> Option<Result<Value, String>> {
        if !ALLOWED.load(Ordering::Relaxed) {
            return None;
        }
        let ip = (*self.ip.lock().unwrap())?;
        let (robot_id, key) = credential?;
        if self
            .retry_after
            .lock()
            .unwrap()
            .is_some_and(|at| Instant::now() < at)
        {
            return None;
        }

        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let mut line = serde_json::to_string(&Request::call(Id::Number(id), call)).ok()?;
        line.push('\n');
        let (tx, rx) = oneshot::channel();

        {
            let mut open = self.open.lock().await;
            if !open
                .as_ref()
                .is_some_and(|o| o.alive.load(Ordering::Relaxed))
            {
                match self.connect(ip, &robot_id, &key).await {
                    Ok(fresh) => *open = Some(fresh),
                    Err(why) => {
                        tracing::info!(%ip, %why, "no wifi lane; Bluetooth it is");
                        *open = None;
                        *self.retry_after.lock().unwrap() = Some(Instant::now() + RETRY_AFTER);
                        return None;
                    }
                }
            }
            let lane = open.as_mut()?;
            self.pending.lock().unwrap().insert(id, tx);
            if lane.write.write_all(line.as_bytes()).await.is_err() {
                self.pending.lock().unwrap().remove(&id);
                lane.alive.store(false, Ordering::Relaxed);
                return None;
            }
        }

        match tokio::time::timeout(budget, rx).await {
            Ok(Ok(reply)) => Some(Ok(reply)),
            // The lane closed under the call: a gateway in front of a `btd`
            // without the lane does exactly this. Bluetooth from here, and
            // for a while — what was sent is never one of the calls that
            // change the robot, so asking again over the radio is harmless.
            Ok(Err(_)) => {
                *self.retry_after.lock().unwrap() = Some(Instant::now() + RETRY_AFTER);
                None
            }
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Some(Err(crate::say::timeout(call.method(), budget)))
            }
        }
    }

    async fn connect(&self, ip: IpAddr, robot_id: &str, key: &[u8; 32]) -> Result<Open, String> {
        let mut remote =
            tokio::time::timeout(CONNECT, TcpStream::connect(SocketAddr::new(ip, LANE_PORT)))
                .await
                .map_err(|_| "connect timed out".to_string())?
                .map_err(|e| e.to_string())?;
        let secure =
            tokio::time::timeout(HANDSHAKE, tcp::app_handshake(&mut remote, key, robot_id))
                .await
                .map_err(|_| "handshake timed out".to_string())?
                .map_err(|_| "handshake refused".to_string())?;

        // The Noise records stay on the far side of a local pipe: this end
        // is a plain byte stream of lines, like any unix-socket client's.
        let (ours, theirs) = tokio::io::duplex(PIPE);
        let alive = Arc::new(AtomicBool::new(true));
        {
            let alive = alive.clone();
            tokio::spawn(async move {
                let _ = tcp::proxy(theirs, remote, secure).await;
                alive.store(false, Ordering::Relaxed);
            });
        }
        let (read, write) = tokio::io::split(ours);
        {
            let alive = alive.clone();
            let pending = self.pending.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(read).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let Ok(value) = serde_json::from_str::<Value>(&line) else {
                        continue;
                    };
                    let Some(id) = value.get("id").and_then(Value::as_u64) else {
                        continue;
                    };
                    if let Some(waiter) = pending.lock().unwrap().remove(&id) {
                        let _ = waiter.send(value);
                    }
                }
                alive.store(false, Ordering::Relaxed);
                // Every waiter learns the lane is gone rather than timing out.
                pending.lock().unwrap().clear();
            });
        }
        tracing::info!(%ip, "wifi lane open");
        Ok(Open { write, alive })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Nothing learned, nothing tried: the session goes to Bluetooth without
    /// a single connect.
    #[tokio::test]
    async fn without_an_address_or_a_setup_code_it_stands_aside() {
        let lane = WifiLane::default();
        let budget = Duration::from_secs(1);
        assert!(lane
            .call(&Call::RobotHealth, Some(("r".into(), [0; 32])), budget)
            .await
            .is_none());
        lane.learn_ip(Some("127.0.0.1".parse().unwrap())).await;
        assert!(lane.call(&Call::RobotHealth, None, budget).await.is_none());
    }

    /// A robot without the lane refuses the port: one try, then Bluetooth
    /// for a while rather than a refused connect on every call.
    #[tokio::test]
    async fn a_refused_port_is_not_asked_again_at_once() {
        let lane = WifiLane::default();
        // Nothing listens on 9444 here.
        lane.learn_ip(Some("127.0.0.1".parse().unwrap())).await;
        let budget = Duration::from_secs(1);
        let cred = Some(("r".to_string(), [0; 32]));
        assert!(lane
            .call(&Call::RobotHealth, cred.clone(), budget)
            .await
            .is_none());
        assert!(lane.retry_after.lock().unwrap().is_some());
        // A new address is a new path, worth trying straight away.
        lane.learn_ip(Some("127.0.0.2".parse().unwrap())).await;
        assert!(lane.retry_after.lock().unwrap().is_none());
    }

    /// The proof survives the run: written into a data folder that does not
    /// exist yet (a first launch), found again by the next start.
    #[test]
    fn the_proof_is_kept_for_the_next_run() {
        let dir = std::env::temp_dir().join(format!("lane-marker-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let marker = dir.join("data").join(MARKER_NAME);
        assert!(!marker.is_file());
        remember(&marker).unwrap();
        assert!(marker.is_file());
        // Twice is harmless.
        remember(&marker).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }
}

//! App-owned localhost bridge to the robot's authenticated media gateway.
//!
//! The webview can speak WebSocket but cannot pin a self-signed robot certificate. It talks to
//! this one-shot loopback listener with a random path token. Native Rust authenticates and
//! encrypts the remote connection with the same per-robot secret proven over BLE.

use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use duck_auth::tcp;
use serde::Serialize;
use tauri::State;
use tokio::io::AsyncReadExt;
use tokio::net::{TcpListener, TcpStream};

use crate::session::Session;

const GATEWAY_PORT: u16 = 9443;

#[derive(Serialize)]
pub struct LocalMedia {
    port: u16,
    token: String,
}

/// Ask Android for local network access, and wait for the answer. The screens call this before
/// they open a session: the system dialog hides the page, and a screen closes its session when
/// hidden, so asking from inside `open_secure_media` lost the first Drive. Elsewhere, nothing to do.
#[tauri::command]
pub async fn ensure_local_network() -> Result<(), String> {
    #[cfg(target_os = "android")]
    tauri_plugin_duck_bond::ensure_local_network().await?;
    Ok(())
}

/// Start one local tunnel for the currently authenticated robot.
/// Legacy PIN sessions return `None` and keep their existing direct LAN path.
///
/// **The robot is reached and authenticated here, before a port is returned**, not later when
/// the webview connects. The webview can only ever see its local socket close, so a failure found
/// after this returns could only be reported as "No answer" — which is what every cause used to
/// look like: a phone Android would not let onto the LAN, a phone on the wrong network, a robot
/// with no gateway, and a wrong setup code. Found here, each comes back as its own sentence.
#[tauri::command]
pub async fn open_secure_media(
    host: String,
    session: State<'_, Session>,
) -> Result<Option<LocalMedia>, String> {
    let Some((robot_id, key)) = session.media_credential() else {
        return Ok(None);
    };
    let address = SocketAddr::new(
        host.parse::<IpAddr>()
            .map_err(|_| "invalid robot address")?,
        GATEWAY_PORT,
    );
    // Before the first LAN connection: on Android 17 an app without this permission has every
    // connection to a local address dropped on the phone, so the robot never sees a packet.
    #[cfg(target_os = "android")]
    tauri_plugin_duck_bond::ensure_local_network().await?;

    let (remote, secure) = authenticate(address, &robot_id, &key).await?;
    // The LAN is open to this phone: the wifi lane may now be tried.
    crate::wifi_lane::allow();
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let token = uuid::Uuid::new_v4().simple().to_string();
    let secret = token.clone();
    tokio::spawn(async move {
        let Ok(Ok((local, _))) =
            tokio::time::timeout(Duration::from_secs(20), listener.accept()).await
        else {
            return;
        };
        if let Err(error) = tunnel(local, remote, secure, &secret).await {
            tracing::warn!(%error, "secure media tunnel ended");
        }
    });
    Ok(Some(LocalMedia { port, token }))
}

/// Reach the robot's gateway and prove the setup code, saying in words which step failed.
async fn authenticate(
    address: SocketAddr,
    robot_id: &str,
    key: &[u8; 32],
) -> Result<(TcpStream, duck_auth::Session), String> {
    let host = address.ip();
    let mut remote = tokio::time::timeout(Duration::from_secs(8), TcpStream::connect(address))
        .await
        .map_err(|_| {
            // Android 17 drops a blocked connection rather than refusing it, so a timeout here is
            // also what a missing permission looks like if it was revoked mid-session.
            format!(
                "No answer from the robot at {host}. Is this phone on the same Wi-Fi as the \
                 robot? (Mobile data, a VPN, or a guest network that isolates devices all stop \
                 it.) On iOS, also allow Local Network for MicroDuck in Settings."
            )
        })?
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::ConnectionRefused => format!(
                "The robot at {host} is on the network but its media gateway is not running. \
                 Restarting the robot usually brings it back."
            ),
            std::io::ErrorKind::PermissionDenied => format!(
                "This phone is not allowing MicroDuck onto the local network, so it cannot reach \
                 {host}. Allow Nearby devices (Android) or Local Network (iOS) for MicroDuck in \
                 Settings, then try again."
            ),
            _ => format!("Could not reach the robot at {host}: {e}"),
        })?;
    let secure = tokio::time::timeout(
        Duration::from_secs(10),
        tcp::app_handshake(&mut remote, key, robot_id),
    )
    .await
    .map_err(|_| format!("The robot at {host} answered but did not finish authenticating."))?
    .map_err(|_| {
        format!(
            "The robot at {host} did not accept this phone's setup code. If the robot was reset \
             or reflashed with a different setup code, forget it in the app and set it up again \
             from its QR code."
        )
    })?;
    Ok((remote, secure))
}

async fn tunnel(
    mut local: TcpStream,
    mut remote: TcpStream,
    mut secure: duck_auth::Session,
    token: &str,
) -> Result<(), String> {
    let request = tokio::time::timeout(Duration::from_secs(10), read_upgrade(&mut local, token))
        .await
        .map_err(|_| "local WebSocket timed out")??;
    let ciphertext = secure
        .seal(&request)
        .map_err(|_| "could not protect WebSocket upgrade")?;
    tcp::write_record(&mut remote, &ciphertext)
        .await
        .map_err(|_| "could not send WebSocket upgrade")?;
    tcp::proxy(local, remote, secure)
        .await
        .map_err(|e| e.to_string())
}

async fn read_upgrade(stream: &mut TcpStream, token: &str) -> Result<Vec<u8>, String> {
    let mut request = Vec::with_capacity(1024);
    while !request.windows(4).any(|bytes| bytes == b"\r\n\r\n") {
        if request.len() >= 8192 {
            return Err("WebSocket upgrade is too large".into());
        }
        let mut chunk = [0; 1024];
        let read = stream.read(&mut chunk).await.map_err(|e| e.to_string())?;
        if read == 0 {
            return Err("WebSocket upgrade ended early".into());
        }
        request.extend_from_slice(&chunk[..read]);
    }
    let expected = format!("GET /{token} HTTP/1.1\r\n");
    if !request.starts_with(expected.as_bytes()) {
        return Err("invalid local media access token".into());
    }
    let mut rewritten = b"GET / HTTP/1.1\r\n".to_vec();
    rewritten.extend_from_slice(&request[expected.len()..]);
    Ok(rewritten)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt;

    #[tokio::test]
    async fn local_token_is_checked_and_removed_before_forwarding() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let client = tokio::spawn(async move {
            let mut client = TcpStream::connect(address).await.unwrap();
            client
                .write_all(b"GET /private-token HTTP/1.1\r\nUpgrade: websocket\r\n\r\n")
                .await
                .unwrap();
        });
        let (mut server, _) = listener.accept().await.unwrap();
        let request = read_upgrade(&mut server, "private-token").await.unwrap();
        assert!(request.starts_with(b"GET / HTTP/1.1\r\n"));
        assert!(!request
            .windows(b"private-token".len())
            .any(|bytes| bytes == b"private-token"));
        client.await.unwrap();
    }
}

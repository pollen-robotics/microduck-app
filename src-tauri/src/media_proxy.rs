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

/// Start one local tunnel for the currently authenticated robot.
/// Legacy PIN sessions return `None` and keep their existing direct LAN path.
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
        if let Err(error) = tunnel(local, address, &robot_id, &key, &secret).await {
            tracing::debug!(%error, "secure media tunnel ended");
        }
    });
    Ok(Some(LocalMedia { port, token }))
}

async fn tunnel(
    mut local: TcpStream,
    address: SocketAddr,
    robot_id: &str,
    key: &[u8; 32],
    token: &str,
) -> Result<(), String> {
    let request = tokio::time::timeout(Duration::from_secs(10), read_upgrade(&mut local, token))
        .await
        .map_err(|_| "local WebSocket timed out")??;
    let mut remote = tokio::time::timeout(Duration::from_secs(10), TcpStream::connect(address))
        .await
        .map_err(|_| "robot media gateway timed out")?
        .map_err(|_| "robot media gateway is unavailable")?;
    let mut secure = tokio::time::timeout(
        Duration::from_secs(10),
        tcp::app_handshake(&mut remote, key, robot_id),
    )
    .await
    .map_err(|_| "robot media authentication timed out")?
    .map_err(|_| "robot media authentication failed")?;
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

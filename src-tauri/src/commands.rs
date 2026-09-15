//! What the webview may ask for.
//!
//! Every one of these returns a typed value or an error string. **React never
//! parses a robot reply** (`mobile-app.md` §3) — a JSON-RPC envelope, an
//! `error` object, a chunked notification and a reconnect are all handled
//! below this line, and a screen sees the result or a sentence.
//!
//! The list is short on purpose and will grow one call at a time. What BLE may
//! carry is `btd/src/route.rs` and nothing here widens it.

use duck_ipc_proto::{Call, NetConnectParams, NetForgetParams, NetScanResult, NetStatusResult};
use serde_json::Value;
use tauri::State;

use crate::link::Advertised;
use crate::session::Session;

/// Unwrap a JSON-RPC envelope into its result, or the error's message.
///
/// The errors name themselves — `METHOD_NOT_FOUND` for a route this release
/// does not have, `INVALID_PARAMS` for a parameter it does not know — which is
/// what `app-path-design.md` §3 says makes proceeding across a version
/// difference safe rather than merely optimistic. So the message is surfaced
/// rather than flattened into "failed".
fn result_of(envelope: Value) -> Result<Value, String> {
    if let Some(error) = envelope.get("error") {
        let message = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("the robot refused the call");
        let code = error.get("code").and_then(Value::as_str).unwrap_or_default();
        return Err(if code.is_empty() {
            message.to_string()
        } else {
            format!("{code}: {message}")
        });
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
    serde_json::from_value(result_of(envelope)?)
        .map_err(|e| format!("the robot's reply was not the shape this app expects: {e}"))
}

/// Everything the radio heard, robots first.
#[tauri::command]
pub async fn scan(session: State<'_, Session>) -> Result<Vec<Advertised>, String> {
    let _ = &session;
    crate::session::scan(tauri_plugin_blec::get_handler().map_err(|e| e.to_string())?).await
}

/// Choose a robot. Connecting is deferred to the first call that needs it,
/// which keeps a mistap on a list row from costing a bond.
#[tauri::command]
pub async fn select_robot(address: String, session: State<'_, Session>) -> Result<(), String> {
    session.bind(&address).await;
    Ok(())
}

/// What the link negotiated, for the diagnostics panel. `None` until something
/// has connected.
#[tauri::command]
pub async fn link_mtu(session: State<'_, Session>) -> Result<Option<u16>, String> {
    Ok(session.mtu().await)
}

/// Name, serial, release — the robot describing itself.
#[tauri::command]
pub async fn system_info(session: State<'_, Session>) -> Result<Value, String> {
    result_of(session.call(&Call::SystemInfo).await?)
}

/// Is the robot alright? The one `robot.*` call a settings screen wants.
#[tauri::command]
pub async fn robot_health(session: State<'_, Session>) -> Result<Value, String> {
    result_of(session.call(&Call::RobotHealth).await?)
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
/// **This carries a wifi passphrase over a link that is currently unencrypted**
/// — `app-path-design.md` §5.5 and §8.1, which is the blocker that closes
/// before a robot is handed to anyone. Nothing here can fix that; it is named
/// so the next person to read this file does not have to find it out.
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
    result_of(
        session
            .call(&Call::NetConnect(NetConnectParams { ssid, psk }))
            .await?,
    )
}

/// Forget a network the robot knows.
#[tauri::command]
pub async fn net_forget(ssid: String, session: State<'_, Session>) -> Result<Value, String> {
    result_of(session.call(&Call::NetForget(NetForgetParams { ssid })).await?)
}

//! Writing an NFC card with the duck's own head.
//!
//! The duck's reader is in its head (`nfcd`), and it answers `nfc.write` and `nfc.read` over BLE:
//! the call waits until somebody touches a card to the head, writes it — one NDEF text record, as
//! a phone app writes it — reads it back, and answers. So a card is flashed with the very reader
//! that will later act on it, and the phone needs no NFC of its own.
//!
//! **One call that waits**, like pairing a gamepad: the answer is the news. `nfcd` files these in
//! the operation lane, so the session's budget (180 s) outlasts the longest wait the daemon
//! honours (120 s). There is no way to call a wait off: a card touched before it runs out is
//! written, which is why the screen asks for a short one.
//!
//! A refusal — no card in time, a MIFARE Classic, a locked card — is an answer, with
//! `written: false` and the duck's reason; only the machinery failing comes back as `Err`.

use duck_ipc_proto::{Call, NfcReadParams, NfcReadResult, NfcWriteParams, NfcWriteResult};
use tauri::State;

use crate::session::Session;

/// Write `text` onto the next card touched to the duck's head, waiting up to `timeout_s`.
#[tauri::command]
pub async fn nfc_write(
    text: String,
    timeout_s: Option<u32>,
    session: State<'_, Session>,
) -> Result<NfcWriteResult, String> {
    crate::commands::typed_result(
        session
            .call(&Call::NfcWrite(NfcWriteParams { text, timeout_s }))
            .await?,
    )
}

/// What the next card touched to the duck's head holds, waiting up to `timeout_s`.
#[tauri::command]
pub async fn nfc_read(
    timeout_s: Option<u32>,
    session: State<'_, Session>,
) -> Result<NfcReadResult, String> {
    crate::commands::typed_result(
        session
            .call(&Call::NfcRead(NfcReadParams { timeout_s }))
            .await?,
    )
}

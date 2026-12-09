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

use duck_ipc_proto::{
    Call, IntentResult, NfcHoldParams, NfcReadParams, NfcReadResult, NfcWriteParams, NfcWriteResult,
};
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

/// **Hold the duck's cards off** (`nfc.hold`, v75): while held, a card touched to its head is read
/// but starts nothing — no mode, no pairing, no photo — so setting up a stack of cards does not
/// switch the mode with each one. `nfc.read` and `nfc.write` work as ever. The hold ends on its
/// own after `ttl_s` (the duck caps it at a minute), so the screen says `on` again while it is
/// open, and `off` when it closes.
///
/// `true` when the duck holds them. `false` when it cannot: a robot older than v75 answers with an
/// error (an older `nfcd` METHOD_NOT_FOUND, an older `btd` PERMISSION_DENIED), and the screen
/// then guards as before, with a read always waiting. Only the link failing is `Err`.
#[tauri::command]
pub async fn nfc_hold(
    on: bool,
    ttl_s: Option<u32>,
    session: State<'_, Session>,
) -> Result<bool, String> {
    let reply = session
        .call(&Call::NfcHold(NfcHoldParams { on, ttl_s }))
        .await?;
    if reply.get("error").is_some() {
        tracing::info!(
            ?reply,
            "no nfc.hold on this robot; the screen guards with reads"
        );
        return Ok(false);
    }
    let held: IntentResult = crate::commands::typed_result(reply)?;
    Ok(held.accepted)
}

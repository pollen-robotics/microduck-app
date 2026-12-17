//! The photos a duck took, brought onto the phone.
//!
//! The duck keeps every photo its photo sequence takes (`nfcd`, `/var/lib/robot/photos`) and
//! answers `photo.list`, `photo.get` and `photo.delete` over BLE, after the setup code. Nothing
//! goes through a server: the picture travels from the duck to this phone and nowhere else.
//!
//! **A picture comes in 16 KiB chunks, and each one is its own call.** That is the daemon's cap
//! (`PhotoGetParams::MAX_LEN`), sized so a reply fits a BLE line; a whole photo is tens of them.
//! So this loops here, in Rust, where a chunk is a `Vec<u8>` rather than a string crossing the
//! IPC bridge twice, and tells the screen how far it got with [`PROGRESS_EVENT`].
//!
//! **What has been fetched is kept**, per duck, under the app's data directory: a preview is
//! fetched once, and a photo opened once opens again without the radio. A photo's name is the
//! time it was taken and the duck never reuses one, so a file here is the photo of that name;
//! a full picture is also checked against the size the duck lists, so a download cut short is
//! fetched again rather than shown half.
//!
//! The screen gets each picture as a `data:` URL. No asset protocol to enable or scope, and a
//! photo is a few hundred kilobytes, which the bridge carries without noticing.

use std::path::{Path, PathBuf};

use base64::Engine as _;
use duck_ipc_proto::{
    Call, PhotoChunk, PhotoDeleteParams, PhotoDeleteResult, PhotoGetParams, PhotoListResult,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::session::Session;

/// How far a photo's download has got: `{name, done, total}`, in bytes.
pub const PROGRESS_EVENT: &str = "photo-progress";

#[derive(Clone, Serialize)]
struct Progress<'a> {
    name: &'a str,
    done: u64,
    total: u64,
}

/// A photo's whole download, chunk by chunk, should the duck answer forever: far past any photo
/// it takes (a 1080p JPEG is well under a megabyte), and a stop for a duck answering wrongly.
const MAX_PHOTO_BYTES: u64 = 16 * 1024 * 1024;

fn typed<T: serde::de::DeserializeOwned>(envelope: serde_json::Value) -> Result<T, String> {
    crate::commands::typed_result(envelope)
}

/// Every photo on the duck, newest first.
#[tauri::command]
pub async fn photo_list(session: State<'_, Session>) -> Result<PhotoListResult, String> {
    typed(session.call(&Call::PhotoList).await?)
}

/// The duck takes a photo: it looks up, counts down with its light and shoots
/// (`photo.take`, v68). Answered when the sequence starts, not when the picture
/// is kept — that arrives in `photo.list` a few seconds later, where the photo
/// watch finds it. A robot older than v68 is never asked: the screen hides the
/// button by the greeting's version.
#[tauri::command]
pub async fn photo_take(
    session: State<'_, Session>,
) -> Result<duck_ipc_proto::IntentResult, String> {
    typed(session.call(&Call::PhotoTake).await?)
}

/// A photo, or its preview, as a `data:` URL: from what this phone kept if it has it, from the
/// duck otherwise. `bytes` is the size `photo.list` gave, so a kept picture of another size is
/// fetched again.
#[tauri::command]
pub async fn photo_fetch(
    name: String,
    preview: bool,
    bytes: Option<u64>,
    app: AppHandle,
    session: State<'_, Session>,
) -> Result<String, String> {
    let path = kept_path(&app, &session, &name, preview)?;
    let kept = std::fs::read(&path)
        .ok()
        .filter(|kept| preview || bytes.is_none_or(|size| kept.len() as u64 == size));
    let jpeg = match kept {
        Some(jpeg) => jpeg,
        None => {
            let jpeg = download(&app, &session, &name, preview).await?;
            keep(&path, &jpeg);
            jpeg
        }
    };
    Ok(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(jpeg)
    ))
}

/// Whether this phone saves and shares a photo natively ([`photo_save`], [`photo_share`]). Android's
/// WebView has neither `navigator.share` nor a long-press "save image", so there it is the plugin.
/// The app's full screen on Android: the system bars hidden (`on`) or shown again. Nothing
/// elsewhere: a desktop window and iOS keep theirs.
/// The drive page held in landscape on Android (`on`), or following the phone again.
/// Nothing elsewhere: the page turns itself when the window is upright (`App.css`).
#[tauri::command]
pub async fn landscape(on: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    return tauri_plugin_duck_bond::landscape(on).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = on;
        Ok(())
    }
}

#[tauri::command]
pub async fn immersive(on: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    return tauri_plugin_duck_bond::immersive(on).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = on;
        Ok(())
    }
}

#[tauri::command]
pub fn photo_native() -> bool {
    cfg!(target_os = "android")
}

/// Put a photo in the phone's gallery (Pictures/MicroDuck), fetching it first if it is not kept.
#[tauri::command]
pub async fn photo_save(
    name: String,
    bytes: Option<u64>,
    app: AppHandle,
    session: State<'_, Session>,
) -> Result<(), String> {
    let _path = whole(&app, &session, &name, bytes).await?;
    #[cfg(target_os = "android")]
    return tauri_plugin_duck_bond::save_photo(&_path.to_string_lossy(), &name).await;
    #[cfg(not(target_os = "android"))]
    Err("Saving to the gallery from here is only built for Android.".into())
}

/// Open the system share sheet on a photo, fetching it first if it is not kept.
#[tauri::command]
pub async fn photo_share(
    name: String,
    bytes: Option<u64>,
    app: AppHandle,
    session: State<'_, Session>,
) -> Result<(), String> {
    let _path = whole(&app, &session, &name, bytes).await?;
    #[cfg(target_os = "android")]
    return tauri_plugin_duck_bond::share_photo(&_path.to_string_lossy(), &name).await;
    #[cfg(not(target_os = "android"))]
    Err("Sharing from here is only built for Android.".into())
}

/// The kept file of the whole photo, fetched now if it is missing or the wrong size.
async fn whole(
    app: &AppHandle,
    session: &Session,
    name: &str,
    bytes: Option<u64>,
) -> Result<PathBuf, String> {
    let path = kept_path(app, session, name, false)?;
    let size = std::fs::metadata(&path).map(|m| m.len()).ok();
    if size.is_none() || bytes.is_some_and(|b| size != Some(b)) {
        let jpeg = download(app, session, name, false).await?;
        keep(&path, &jpeg);
        if !path.is_file() {
            return Err(
                "The photo could not be kept on this phone, so it cannot be handed on.".into(),
            );
        }
    }
    Ok(path)
}

/// Delete a photo on the duck, and what this phone kept of it.
#[tauri::command]
pub async fn photo_delete(
    name: String,
    app: AppHandle,
    session: State<'_, Session>,
) -> Result<PhotoDeleteResult, String> {
    let result: PhotoDeleteResult = typed(
        session
            .call(&Call::PhotoDelete(PhotoDeleteParams { name: name.clone() }))
            .await?,
    )?;
    for preview in [false, true] {
        if let Ok(path) = kept_path(&app, &session, &name, preview) {
            let _ = std::fs::remove_file(path);
        }
    }
    Ok(result)
}

/// The photo from the duck, a chunk a call, saying how far it got after each.
async fn download(
    app: &AppHandle,
    session: &Session,
    name: &str,
    preview: bool,
) -> Result<Vec<u8>, String> {
    let mut jpeg = Vec::new();
    loop {
        let chunk: PhotoChunk = typed(
            session
                .call(&Call::PhotoGet(PhotoGetParams {
                    name: name.to_owned(),
                    preview,
                    offset: jpeg.len() as u64,
                    len: None,
                }))
                .await?,
        )?;
        if chunk.total > MAX_PHOTO_BYTES {
            return Err(format!(
                "the duck says this photo is {} bytes, which is no photo",
                chunk.total
            ));
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(chunk.data.as_bytes())
            .map_err(|e| format!("the duck sent a chunk that is not base64: {e}"))?;
        jpeg.extend_from_slice(&bytes);
        if !preview {
            let _ = app.emit(
                PROGRESS_EVENT,
                Progress {
                    name,
                    done: jpeg.len() as u64,
                    total: chunk.total,
                },
            );
        }
        if jpeg.len() as u64 >= chunk.total {
            jpeg.truncate(chunk.total as usize);
            return Ok(jpeg);
        }
        if bytes.is_empty() {
            return Err("the duck stopped sending before the end of the photo".into());
        }
    }
}

/// Where this phone keeps a photo of the duck it is talking to.
fn kept_path(
    app: &AppHandle,
    session: &Session,
    name: &str,
    preview: bool,
) -> Result<PathBuf, String> {
    if !safe(name) {
        return Err(format!("{name:?} is not a photo's name"));
    }
    let duck = session
        .media_credential()
        .map(|(robot_id, _)| robot_id)
        .or_else(|| session.bound_to())
        .ok_or("no duck is open")?;
    let duck: String = duck
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("photos")
        .join(duck);
    Ok(if preview {
        dir.join("previews").join(format!("{name}.jpg"))
    } else {
        dir.join(format!("{name}.jpg"))
    })
}

/// The duck's own rule for a photo's name, here too, since it becomes a file name on the phone.
fn safe(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Keep a fetched photo, whole or not at all. Failing to keep it costs a fetch next time, so it is
/// not worth an error.
fn keep(path: &Path, jpeg: &[u8]) {
    let Some(dir) = path.parent() else { return };
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let partial = path.with_extension("jpg.partial");
    if std::fs::write(&partial, jpeg).is_ok() && std::fs::rename(&partial, path).is_err() {
        let _ = std::fs::remove_file(&partial);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_the_ducks_kind_or_nothing() {
        assert!(safe("2026-11-11_14-03-27-2"));
        for bad in ["", "../x", "a/b", ".hidden", "-x", "a.jpg"] {
            assert!(!safe(bad), "{bad:?}");
        }
    }
}

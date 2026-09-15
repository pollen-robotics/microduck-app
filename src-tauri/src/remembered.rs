//! Which robot this phone belongs to, across launches.
//!
//! `app-path-design.md` §8.2 is prescriptive about this and the rules are not
//! interchangeable:
//!
//! **Store the serial as the key.** It is the only handle that survives both a
//! rename and a change of Bluetooth address — and the address moving is not
//! hypothetical (§8.6 watched it move fifteen times on one board with no
//! reflash). A favourite hung off anything else eventually points at nothing,
//! or worse, at somebody else's robot.
//!
//! **Store the address too, as the fast path.** Going straight back to a known
//! address skips a scan entirely, which is the difference between an app that
//! opens on your robot and one that opens on a spinner. But it is a *cache*:
//! it dies with the adapter's address, and the serial is what re-establishes
//! which robot it meant.
//!
//! So the address is how we try, and the serial is how we check. Getting that
//! backwards would silently adopt whichever robot answers at a remembered
//! address, which on a shelf of three is a real thing to do to somebody.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// The robot this phone opens on.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Remembered {
    /// The SoC serial. `None` from a robot that has none to report, which
    /// leaves the address as the only handle and is worth knowing about — it
    /// means a moved address loses the robot.
    pub serial: Option<String>,
    /// Where it was last reachable. A cache, not the identity.
    pub address: String,
    /// What it was called, so the app can name it before it has connected.
    pub name: String,
}

fn path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("robot.json"))
}

/// The remembered robot, or `None` if there is not one — including when the
/// file is unreadable or from a version that wrote a different shape.
///
/// A corrupt file is treated as no file rather than as an error to report: the
/// recovery is the robot picker, which is one tap and where a first-time user
/// starts anyway.
pub fn load(app: &AppHandle) -> Option<Remembered> {
    let text = std::fs::read_to_string(path(app)?).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn save(app: &AppHandle, robot: &Remembered) {
    let Some(path) = path(app) else { return };
    if let Ok(text) = serde_json::to_string_pretty(robot) {
        let _ = std::fs::write(path, text);
    }
}

pub fn forget(app: &AppHandle) {
    if let Some(path) = path(app) {
        let _ = std::fs::remove_file(path);
    }
}

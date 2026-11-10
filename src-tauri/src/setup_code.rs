//! A robot's `md1:` setup code, kept in the platform's secret store.
//!
//! The code is a bearer secret for the whole robot, so it is never written to
//! `robots.json` (a plain file in the app's data, readable from an unencrypted
//! backup) and never handed to the webview. It lives in the iOS Keychain or the
//! Android Keystore, one entry per robot, keyed by the robot's serial — the
//! same handle `remembered` uses, so it survives a rename and a moved
//! Bluetooth address.
//!
//! **Saved only once it has worked.** `commands::system_info` is the one place
//! that saves: it runs after the secure handshake succeeded and the robot has
//! said its serial. A mistyped code never reaches the store, and a new code
//! that works replaces the old one.
//!
//! **Every failure here is soft.** A store that cannot be reached costs the
//! user a paste, not a connection, so errors are logged and swallowed.

use keyring_core::{Entry, Error};

/// The service name every entry is filed under. The account is the serial.
const SERVICE: &str = "com.pollen-robotics.microduck.setup-code";

/// Install the platform's store as the default. Call once at startup.
///
/// Desktop builds other than macOS have none; they behave as before this
/// existed, asking for the code after every launch.
pub fn init() {
    #[cfg(target_os = "ios")]
    let store = apple_native_keyring_store::protected::Store::new();
    #[cfg(target_os = "macos")]
    let store = apple_native_keyring_store::keychain::Store::new();
    #[cfg(target_os = "android")]
    let store = android_native_keyring_store::Store::new();
    #[cfg(any(target_os = "ios", target_os = "macos", target_os = "android"))]
    match store {
        Ok(store) => keyring_core::set_default_store(store),
        Err(error) => tracing::warn!(%error, "no secret store; setup codes will not be remembered"),
    }
}

fn entry(serial: &str) -> Option<Entry> {
    Entry::new(SERVICE, serial)
        .inspect_err(|error| match error {
            // No store installed: a desktop dev build, or `init` failed and said so.
            Error::NoDefaultStore => {}
            _ => tracing::warn!(%error, "cannot address the setup code entry"),
        })
        .ok()
}

/// Remember the code this robot just accepted.
pub fn save(serial: &str, code: &str) {
    if let Some(entry) = entry(serial) {
        if let Err(error) = entry.set_password(code) {
            tracing::warn!(%error, "could not store the setup code");
        }
    }
}

/// The code this robot last accepted, if one is stored.
pub fn load(serial: &str) -> Option<String> {
    match entry(serial)?.get_password() {
        Ok(code) => Some(code),
        Err(Error::NoEntry) => None,
        Err(error) => {
            tracing::warn!(%error, "could not read the setup code");
            None
        }
    }
}

/// Stop remembering this robot's code: it was forgotten, or it now opens with a PIN.
pub fn forget(serial: &str) {
    if let Some(entry) = entry(serial) {
        match entry.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => {}
            Err(error) => tracing::warn!(%error, "could not delete the setup code"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every test shares one in-memory store: the default store is process-wide.
    fn store() {
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| {
            keyring_core::set_default_store(keyring_core::sample::Store::new().unwrap())
        });
    }

    #[test]
    fn a_saved_code_comes_back_by_serial_and_is_replaced_by_a_newer_one() {
        store();
        assert_eq!(load("serial-a"), None);
        save("serial-a", "md1:duck-a:old");
        save("serial-b", "md1:duck-b:other");
        assert_eq!(load("serial-a").as_deref(), Some("md1:duck-a:old"));
        save("serial-a", "md1:duck-a:new");
        assert_eq!(load("serial-a").as_deref(), Some("md1:duck-a:new"));
        assert_eq!(load("serial-b").as_deref(), Some("md1:duck-b:other"));
    }

    #[test]
    fn forgetting_removes_only_that_robot_and_is_harmless_twice() {
        store();
        save("serial-c", "md1:duck-c:code");
        save("serial-d", "md1:duck-d:code");
        forget("serial-c");
        forget("serial-c");
        assert_eq!(load("serial-c"), None);
        assert_eq!(load("serial-d").as_deref(), Some("md1:duck-d:code"));
    }
}

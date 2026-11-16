//! Errors as sentences, with the technical words kept underneath.
//!
//! **What a screen shows first is what to do.** A Bluetooth stack's
//! `Timeout during execution of write`, `net.scan did not answer within 30s`
//! or a serde complaint about a missing field are true and useful — to whoever
//! files the bug. To somebody holding a duck they read as the app being broken.
//!
//! So an error leaving the Rust side is a sentence, optionally followed by
//! [`DETAIL`] and the original words. The webview shows the sentence and keeps
//! the rest behind a "Details" tap (`ErrorNote.tsx`), which is the split the
//! protocol already makes for `net.connect`: `reason` to act on, `detail` "for
//! a support ticket, never shown as the primary message".
//!
//! One error string rather than a struct, because every command already
//! returns `Result<_, String>` and the screens that match on an error's text —
//! the PIN form, mainly — keep working on the whole of it.

use std::fmt::Display;
use std::time::Duration;

use duck_ipc_proto::{code, ConnectFailure};

/// Between the sentence and the details. Mirrored by `ErrorNote.tsx`.
pub const DETAIL: &str = "\n\n";

/// A sentence, with the words it replaced kept for whoever needs them.
pub fn with_detail(sentence: &str, detail: impl Display) -> String {
    let detail = detail.to_string();
    if detail.trim().is_empty() {
        sentence.to_string()
    } else {
        format!("{sentence}{DETAIL}{detail}")
    }
}

/// The Bluetooth link failed, or never came up, and the one retry did not help.
pub fn link(detail: impl Display) -> String {
    with_detail(
        "Lost the Bluetooth connection to the duck. Keep the phone close to it, check it is \
         switched on, and try again.",
        detail,
    )
}

/// A call the robot did not answer within its budget.
pub fn timeout(method: &str, budget: Duration) -> String {
    with_detail(
        "The duck did not answer in time. It may be busy or starting up — try again in a moment.",
        format!("{method} did not answer within {budget:?}"),
    )
}

/// The robot answered, but not in a shape this build reads.
pub fn shape(detail: impl Display) -> String {
    with_detail(
        "This app and the duck's software do not understand each other here. Updating the duck \
         or the app should fix it.",
        format!("the robot's reply was not the shape this app expects: {detail}"),
    )
}

/// A JSON-RPC error from the robot.
///
/// **The daemon's own message is usually already a sentence** — its refusals
/// are written for `robotctl`'s users — so it stays the headline unless the
/// code says something more useful than the message does.
pub fn refusal(code: Option<i64>, message: &str) -> String {
    let named = |c: i32| code == Some(i64::from(c));
    let sentence = if named(code::METHOD_NOT_FOUND) {
        "The duck's software cannot do this yet. Updating the duck should fix it."
    } else if named(code::BUSY) {
        "The duck is busy with something else. Try again in a moment."
    } else if named(code::INTERNAL_ERROR) {
        "Something went wrong on the duck. Try again; restarting it usually helps if it keeps \
         happening."
    } else if named(code::NETWORK) {
        "The duck could not reach the internet. Check its wifi in Settings."
    } else {
        return message.to_string();
    };
    with_detail(sentence, message)
}

/// Why the robot could not join a network, by the reason it gave.
pub fn wifi(reason: &ConnectFailure, detail: Option<&str>) -> String {
    let sentence = match reason {
        ConnectFailure::BadKey => "Wrong password. Check it and try again.",
        ConnectFailure::NotFound => {
            "The duck cannot see that network. Move it closer to the router, or check the name."
        }
        ConnectFailure::Timeout => {
            "The duck joined the network but never got an address. Try again — the router may \
             be slow to answer."
        }
        ConnectFailure::Unsupported => {
            "The duck cannot join this kind of network (enterprise or WEP security). Pick \
             another one."
        }
        ConnectFailure::Other => "The duck could not join that network. Try again.",
    };
    with_detail(sentence, detail.unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_detail_means_no_separator() {
        assert_eq!(with_detail("Done.", ""), "Done.");
        assert_eq!(with_detail("Done.", "  "), "Done.");
    }

    #[test]
    fn the_sentence_comes_first_and_the_words_stay() {
        let text = link("Timeout during execution of write");
        let (sentence, detail) = text.split_once(DETAIL).unwrap();
        assert!(
            sentence.starts_with("Lost the Bluetooth connection"),
            "{sentence}"
        );
        assert_eq!(detail, "Timeout during execution of write");
    }

    /// A refusal whose code adds nothing is the daemon's sentence, unchanged.
    #[test]
    fn an_unremarkable_refusal_is_the_robots_own_words() {
        assert_eq!(
            refusal(
                Some(i64::from(code::PERMISSION_DENIED)),
                "not over Bluetooth"
            ),
            "not over Bluetooth"
        );
        assert_eq!(refusal(None, "the robot is busy"), "the robot is busy");
    }

    #[test]
    fn a_busy_robot_says_so_and_keeps_the_message() {
        let text = refusal(Some(i64::from(code::BUSY)), "an update is running");
        assert!(text.starts_with("The duck is busy"), "{text}");
        assert!(text.ends_with("an update is running"), "{text}");
    }

    #[test]
    fn a_wrong_password_is_called_one() {
        assert_eq!(
            wifi(&ConnectFailure::BadKey, None),
            "Wrong password. Check it and try again."
        );
        assert!(wifi(&ConnectFailure::Other, Some("nm: 53")).ends_with("nm: 53"));
    }
}

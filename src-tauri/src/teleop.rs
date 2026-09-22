//! Driving the robot over WebRTC, with the protocol still owned by the daemon.
//!
//! **The media has to live in the webview and the protocol does not, so it
//! doesn't.** A `RTCPeerConnection` and a `<video>` element are the webview's
//! by nature — WKWebView does WebRTC natively, and there is no Rust equivalent
//! to embed in a phone that would get frames onto a screen any other way. But
//! the `control` datachannel carries the *same* JSON-RPC as BLE
//! (`remote-webrtc.md` §5), and hand-writing those envelopes in TypeScript
//! would reintroduce exactly the drift `mobile-app.md` §3 arranges the whole
//! app to avoid.
//!
//! So the split is: **the webview moves the bytes, this module decides what
//! they are.** Every function here returns a line built by
//! `proto::Request` from a `proto::Call`, and the webview's only job is
//! `channel.send(line)`. A field renamed in the daemon fails this build, where
//! a `{vx, vy, vyaw}` object literal in a `.ts` file would keep compiling and
//! start steering wrong.
//!
//! **These are notifications, not calls.** `duck_ipc_proto::Request::notify`
//! sends no id and expects no reply, which is how continuous intents travel:
//! at 50 Hz a reply per message would be pure overhead, and there is nothing
//! useful to say about a velocity that is superseded 20 ms later. Discrete
//! commands still use `Request::call` — "refused, and here is why" is an answer
//! the caller needs.

use duck_ipc_proto::{
    Call, HeadParams, Id, LookParams, MoveParams, RebootMotorsParams, Request, SubscribeParams,
};

/// Serialise a notification, or say why it could not be.
///
/// Infallible in practice — these types always serialise — but the signature
/// keeps that an assertion rather than an `unwrap` in a path that steers a
/// robot.
fn notify(call: &Call) -> Result<String, String> {
    serde_json::to_string(&Request::notify(call)).map_err(|e| e.to_string())
}

/// A velocity twist: forward, left, and turning left, all positive.
///
/// The frame is the robot's trunk, right-handed, `x` forward and `y` left, in
/// metres and radians per second. That convention is written down once in
/// `duck-ipc-proto` precisely because it was not, and every consumer then
/// determined it empirically and disagreed — which is the same reason this
/// takes three named numbers rather than an array.
#[tauri::command]
pub fn teleop_move(vx: f64, vy: f64, vyaw: f64) -> Result<String, String> {
    notify(&Call::RobotMove(MoveParams { vx, vy, vyaw }))
}

/// Stop. The twist that means "no longer asking for anything".
///
/// Worth its own command rather than three zeros at a call site, because it is
/// the one a finger lifting off a control has to produce and getting it wrong
/// is a robot that keeps walking.
///
/// Not an emergency stop, and nothing here should imply it is: `robot.stop`
/// stays refused over the radio (`btd/src/route.rs`) on the grounds that a stop
/// button over a sometimes-absent link is worse than none, because it *looks*
/// like an e-stop. The real backstop is `robotd`'s deadman, which zeroes the
/// twist when intents stop arriving — so a dropped link stops the robot whether
/// or not this was sent.
#[tauri::command]
pub fn teleop_stop() -> Result<String, String> {
    notify(&Call::RobotMove(MoveParams::default()))
}

/// Where the head points, in joint angles.
#[tauri::command]
pub fn teleop_head(
    neck_pitch: f64,
    head_pitch: f64,
    head_yaw: f64,
    head_roll: f64,
) -> Result<String, String> {
    notify(&Call::RobotHead(HeadParams {
        neck_pitch,
        head_pitch,
        head_yaw,
        head_roll,
    }))
}

/// The id `robot.rebootMotors`'s answer comes back under. Fixed like the two
/// below, and for the same reason: there is one of these at a time and nothing
/// is queued behind it.
pub const REBOOT_MOTORS_ID: u64 = 3;

/// Reboot the servos, clearing a latched hardware error without pulling the
/// battery.
///
/// **What it is for**: an overload, an overheat or an electrical shock latches
/// in the servo and holds torque off until the servo is power-cycled. Until
/// that is cleared, `robot.init` stands up a robot with a dead joint in it and
/// nothing on the health screen fixes it — the way out was to open the duck.
///
/// **Why it is here and not in `commands.rs` with `robot.init`**: `btd`
/// refuses it over the radio, in the same arm as `robot.relax` and for the
/// same stated reason — "a servo bus cycled while the robot is standing is the
/// same fall by another route", a button whose failure mode is the floor.
/// `mediad` permits it, and its route says why in as many words: the peer
/// holding this session has the camera, so the condition BLE could not
/// meet — that whoever pressed it is looking at the robot — is met here rather
/// than waived. This command exists on this transport because that is the
/// transport it is allowed on.
///
/// **A call, not a notification.** The proto calls it discrete, and unlike a
/// twist there is no next one 100 ms behind it to cover a line that was
/// dropped while the channel was closed.
///
/// **Every servo, and no way to name some.** `RebootMotorsParams::default()`
/// is an empty list, which the daemon reads as all of them — the same thing
/// `padd`'s D-pad and `robotctl` with no ids send. A phone is not where
/// somebody knows that it is servo 11; and it would buy nothing if it were,
/// because torque goes off on *every* joint first either way. Rebooting one
/// leg would leave the robot just as limp and one latched servo still latched.
#[tauri::command]
pub fn teleop_reboot_motors() -> Result<String, String> {
    serde_json::to_string(&Request::call(
        Id::Number(REBOOT_MOTORS_ID),
        &Call::RobotRebootMotors(RebootMotorsParams::default()),
    ))
    .map_err(|e| e.to_string())
}

/// Where the head points, as a place to look at rather than angles to hold.
#[tauri::command]
pub fn teleop_look(x: f64, y: f64, z: f64, neck_pitch: f64) -> Result<String, String> {
    notify(&Call::RobotLook(LookParams {
        x,
        y,
        z,
        neck_pitch,
    }))
}

/// Ask the robot to stream its state.
///
/// **A call rather than a notification**, unlike everything above: this one
/// wants an answer, and the stream that follows is the answer continuing. The
/// id is fixed because there is only ever one of these per session and nothing
/// waits on its reply — the state lines that follow carry no id at all, which
/// is what makes them notifications rather than a hundred late replies.
///
/// `hz` bounds the rate. A driving screen wants enough to know the robot has
/// fallen and no more; this is not a telemetry recorder.
#[tauri::command]
pub fn teleop_subscribe(hz: u32) -> Result<String, String> {
    serde_json::to_string(&Request::call(
        Id::Number(1),
        &Call::RobotSubscribe(SubscribeParams { hz: Some(hz) }),
    ))
    .map_err(|e| e.to_string())
}

/// The id `media.video`'s answer comes back under. Fixed, like the
/// subscription's, because there is one of these per session.
pub const VIDEO_ID: i64 = 2;

/// Ask what the video is — and, the only part that matters here, **how far the
/// camera is mounted from upright**.
///
/// `mediad` stopped rotating pixels: a `videoflip` in the pipeline cost the
/// encoder its zero-copy path and the board 22 fps, so the stream is the
/// picture the camera took, sideways on a robot whose camera is mounted a
/// quarter turn off. Whoever displays it turns it instead, which on a phone is
/// a CSS transform and free. The page cannot work the angle out for itself — a
/// 180° mount is indistinguishable from an upright one — so it is told.
///
/// **Asked rather than waited for.** `mediad` also pushes this as a
/// notification when the channel opens, but its own comment calls that
/// best-effort: it may be sent before the peer's datachannel is open and then
/// it is simply dropped. A client that only listened would show a sideways
/// picture every time that race went the wrong way.
///
/// Hand-written rather than built from a `Call`, unlike everything above,
/// because `media.video` is answered by `mediad`'s session rather than routed
/// to a daemon and so has no variant in `duck-ipc-proto`. The line is pinned
/// by the test below instead.
#[tauri::command]
pub fn teleop_video() -> Result<String, String> {
    serde_json::to_string(&serde_json::json!({
        "jsonrpc": "2.0",
        "id": VIDEO_ID,
        "method": "media.video",
        "params": {},
    }))
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The wire names, pinned. This is the whole point of building the line
    /// here rather than in TypeScript: if `MoveParams` is renamed in the
    /// daemon, this fails rather than the robot steering oddly.
    #[test]
    fn a_twist_is_the_method_and_fields_the_daemon_defines() {
        let line = teleop_move(0.2, 0.0, -0.4).unwrap();
        let sent: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(sent["method"], "robot.move");
        assert_eq!(sent["params"]["vx"], 0.2);
        assert_eq!(sent["params"]["vyaw"], -0.4);
    }

    /// **No id**, which is what makes it a notification: no reply is coming and
    /// none is waited for. A twist that expected an answer would queue 50
    /// pending promises a second, none of which would ever resolve.
    #[test]
    fn a_continuous_intent_carries_no_id() {
        let sent: serde_json::Value =
            serde_json::from_str(&teleop_move(1.0, 0.0, 0.0).unwrap()).unwrap();
        assert!(
            sent.get("id").is_none(),
            "an intent must not ask for a reply"
        );
        assert_eq!(sent["jsonrpc"], "2.0");
    }

    /// A subscription is the one thing here that asks for an answer.
    #[test]
    fn subscribing_is_a_call_and_carries_an_id() {
        let sent: serde_json::Value = serde_json::from_str(&teleop_subscribe(5).unwrap()).unwrap();
        assert_eq!(sent["method"], "robot.subscribe");
        assert_eq!(sent["params"]["hz"], 5);
        assert!(sent.get("id").is_some(), "a subscription expects a reply");
    }

    /// Stopping is all three zeros, not an absent field — a partial twist would
    /// leave the robot doing whatever the missing axis said last.
    #[test]
    fn stopping_is_a_complete_zero_twist() {
        let sent: serde_json::Value = serde_json::from_str(&teleop_stop().unwrap()).unwrap();
        assert_eq!(sent["params"]["vx"], 0.0);
        assert_eq!(sent["params"]["vy"], 0.0);
        assert_eq!(sent["params"]["vyaw"], 0.0);
    }

    /// A servo reboot is a call, and it carries the id the screen recognises
    /// its answer by.
    ///
    /// **The id is the pin that matters.** An `IntentResult` is two optional
    /// fields, and nothing about the shape of `{"accepted": true}` tells it
    /// apart from the next answer to arrive on this channel — so the screen
    /// matches on the id, and this is where the number it mirrors is fixed.
    #[test]
    fn rebooting_the_servos_is_a_call_under_a_known_id() {
        let sent: serde_json::Value =
            serde_json::from_str(&teleop_reboot_motors().unwrap()).unwrap();
        assert_eq!(sent["method"], "robot.rebootMotors");
        assert_eq!(sent["id"], REBOOT_MOTORS_ID);
        assert_eq!(REBOOT_MOTORS_ID, 3, "`api.ts` mirrors this number");
    }

    /// Every servo, which is an *empty* list and not an absent field.
    ///
    /// `RebootMotorsParams` is `#[serde(default, deny_unknown_fields)]`, so
    /// either would decode — but the empty list is what says "all of them" on
    /// purpose rather than by omission, and a params object that stopped
    /// carrying `ids` would be the first sign this stopped being built from
    /// the daemon's own type.
    #[test]
    fn a_servo_reboot_names_no_ids_and_so_means_all_of_them() {
        let sent: serde_json::Value =
            serde_json::from_str(&teleop_reboot_motors().unwrap()).unwrap();
        assert_eq!(sent["params"]["ids"], serde_json::json!([]));
    }

    /// Each answered call on this channel gets its own id. Two sharing one
    /// would be two answers the screen could not tell apart, which is the
    /// failure the ids exist to prevent.
    #[test]
    fn the_answered_calls_do_not_share_an_id() {
        let subscribe: serde_json::Value =
            serde_json::from_str(&teleop_subscribe(5).unwrap()).unwrap();
        let video: serde_json::Value = serde_json::from_str(&teleop_video().unwrap()).unwrap();
        let reboot: serde_json::Value =
            serde_json::from_str(&teleop_reboot_motors().unwrap()).unwrap();
        let ids = [&subscribe["id"], &video["id"], &reboot["id"]];
        for (i, a) in ids.iter().enumerate() {
            for b in ids.iter().skip(i + 1) {
                assert_ne!(a, b, "two calls answered under one id");
            }
        }
    }

    /// The one line here that is not built from a `Call`, so the wire names
    /// have nothing else pinning them.
    #[test]
    fn the_video_question_is_the_line_mediad_answers() {
        let sent: serde_json::Value = serde_json::from_str(&teleop_video().unwrap()).unwrap();
        assert_eq!(sent["jsonrpc"], "2.0");
        assert_eq!(sent["method"], "media.video");
        assert_eq!(sent["id"], VIDEO_ID);
        assert!(sent["params"].is_object());
    }
}

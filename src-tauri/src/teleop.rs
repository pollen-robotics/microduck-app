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
    AutonomyParams, Call, FlashlightColor, FlashlightParams, HeadParams, Id, LaserTrackParams,
    LookParams, MouthParams, MoveParams, Request, SoccerParams, SubscribeParams, ThereminParams,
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

/// How far the beak is open, 0 shut to 1 wide: what the pad's triggers send.
///
/// **The robot does not move its beak for a sound**: `robot.sound` only plays
/// it, and the pad opens the mouth beside it. So a quack from the app sends
/// this too, open and then shut. Over the datachannel only — `btd` keeps it
/// off Bluetooth with the rest of teleop (`route.rs`). A continuous intent
/// with no deadman: whoever opens it shuts it.
#[tauri::command]
pub fn teleop_mouth(open: f64) -> Result<String, String> {
    notify(&Call::RobotMouth(MouthParams { open }))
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
        alpha: None,
    }))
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

/// The play modes the video connection may switch, and the one-line names
/// the webview uses for them.
///
/// **Bluetooth first, the datachannel as the fallback.** A `btd` from v67 on
/// routes every one of these (`commands.rs`'s `robot_play`); an older one
/// refuses them, and `mediad` has always routed them all — so the same call
/// goes here, over a video connection whose picture nobody has to see.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlayMode {
    /// Follow a laser dot on the floor.
    Laser,
    /// Soccer mode by hand: the pad's bumpers kick.
    Soccer,
    /// Soccer on its own: find the purple ball, walk to it, kick it.
    SoccerAuto,
    /// The duck on its own (`autod`).
    Autonomous,
    /// The ToF theremin.
    Theremin,
    /// The face light. A toggle on the wire, so `on` is ignored.
    Flashlight,
}

/// Where each mode's answer comes back: a fixed id per mode, after the
/// subscription's and `media.video`'s, so the screen can tell which tap the
/// robot is answering.
pub const MODE_ID_BASE: u64 = 10;

impl PlayMode {
    fn id(self) -> u64 {
        MODE_ID_BASE
            + match self {
                PlayMode::Laser => 0,
                PlayMode::Soccer => 1,
                PlayMode::SoccerAuto => 2,
                PlayMode::Autonomous => 3,
                PlayMode::Theremin => 4,
                PlayMode::Flashlight => 5,
            }
    }

    pub(crate) fn call(self, on: bool) -> Call {
        match self {
            PlayMode::Laser => Call::RobotLaserTrack(LaserTrackParams { active: on }),
            PlayMode::Soccer => Call::RobotSoccer(SoccerParams {
                active: on,
                autonomous: false,
            }),
            // Off means soccer off altogether: the person asked for the ball
            // game to stop, not for it to fall back to hand-driven soccer.
            PlayMode::SoccerAuto => Call::RobotSoccer(SoccerParams {
                active: on,
                autonomous: on,
            }),
            PlayMode::Autonomous => Call::RobotAutonomous(AutonomyParams { active: on }),
            PlayMode::Theremin => Call::RobotTheremin(ThereminParams { active: on }),
            PlayMode::Flashlight => Call::RobotFlashlight(FlashlightParams {
                toggle: true,
                color: FlashlightColor::Cyan,
                ..FlashlightParams::default()
            }),
        }
    }
}

/// Switch a play mode on or off. **A request**, answered under the mode's id:
/// "refused, and here is why" is what the screen shows under the chips.
#[tauri::command]
pub fn teleop_mode(mode: PlayMode, on: bool) -> Result<String, String> {
    serde_json::to_string(&Request::call(Id::Number(mode.id()), &mode.call(on)))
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
    fn the_beak_is_robot_mouth_and_asks_for_no_reply() {
        let sent: serde_json::Value = serde_json::from_str(&teleop_mouth(0.9).unwrap()).unwrap();
        assert_eq!(sent["method"], "robot.mouth");
        assert_eq!(sent["params"]["open"], 0.9);
        assert!(sent.get("id").is_none());
    }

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

    /// Each mode is the daemon's own method, asked as a request under its own id.
    #[test]
    fn each_mode_is_the_method_the_daemon_defines() {
        let cases = [
            (PlayMode::Laser, "robot.laserTrack"),
            (PlayMode::Soccer, "robot.soccer"),
            (PlayMode::SoccerAuto, "robot.soccer"),
            (PlayMode::Autonomous, "robot.autonomous"),
            (PlayMode::Theremin, "robot.theremin"),
            (PlayMode::Flashlight, "robot.flashlight"),
        ];
        let mut ids = std::collections::HashSet::new();
        for (mode, method) in cases {
            let sent: serde_json::Value =
                serde_json::from_str(&teleop_mode(mode, true).unwrap()).unwrap();
            assert_eq!(sent["method"], method);
            assert!(
                ids.insert(sent["id"].as_i64().unwrap()),
                "{method}: ids must differ"
            );
        }
    }

    /// Soccer on its own is both switches; switching it off ends soccer.
    #[test]
    fn soccer_on_its_own_sets_both_switches() {
        let on: serde_json::Value =
            serde_json::from_str(&teleop_mode(PlayMode::SoccerAuto, true).unwrap()).unwrap();
        assert_eq!(on["params"]["active"], true);
        assert_eq!(on["params"]["autonomous"], true);
        let off: serde_json::Value =
            serde_json::from_str(&teleop_mode(PlayMode::SoccerAuto, false).unwrap()).unwrap();
        assert_eq!(off["params"]["active"], false);
    }

    /// The light flips, whatever `on` says.
    #[test]
    fn the_light_is_a_toggle() {
        let sent: serde_json::Value =
            serde_json::from_str(&teleop_mode(PlayMode::Flashlight, false).unwrap()).unwrap();
        assert_eq!(sent["params"]["toggle"], true);
    }

    /// The webview names modes in snake_case.
    #[test]
    fn modes_are_named_as_the_webview_sends_them() {
        let mode: PlayMode = serde_json::from_str("\"soccer_auto\"").unwrap();
        assert_eq!(mode, PlayMode::SoccerAuto);
    }
}

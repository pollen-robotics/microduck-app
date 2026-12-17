//! The app's Rust half, which is where the protocol lives.
//!
//! `mobile-app.md` §3: `tauri-plugin-blec` exposes a Rust handler as well as a
//! JS one, and it is the *same* handler — so the radio is driven from here, by
//! code that depends on the daemon's own `duck-ipc-proto` and `duck_ble::framing`.
//! The webview gets typed commands and never parses a robot reply.
//!
//! That is the argument for Tauri over every other cross-platform toolkit, and
//! it is not the usual one: they all give you one codebase, only this one lets
//! the client speak the server's own types. The property it buys is that the
//! app cannot drift from the daemon — a protocol change fails this build the
//! same way it fails `btd`'s routing table.
//!
//! | | |
//! |---|---|
//! | [`link`] | bytes: scan, connect, chunk, reassemble |
//! | [`session`] | the app's core: reconnect, re-authenticate, correlate by id |
//! | [`commands`] | the short list the webview may call |
//! | [`remembered`] | which robots this phone knows, and how each is checked |
//! | [`setup_code`] | each robot's `md1:` code, in the Keychain or Keystore |
//! | [`teleop`] | the lines the webview sends over WebRTC's datachannel |

use tauri::Manager;

mod commands;
mod link;
mod media_proxy;
mod nfc;
mod photos;
mod remembered;
mod say;
mod session;
mod setup_code;
mod teleop;
mod wifi_lane;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Logs from the Bluetooth stack, only when asked for: `RUST_LOG=debug`, or
    // narrower — `RUST_LOG=tauri_plugin_blec=debug,microduck_app_lib=debug`.
    // Without it nothing is printed, which is what a release wants.
    if let Ok(filter) = tracing_subscriber::EnvFilter::try_from_default_env() {
        let _ = tracing_subscriber::fmt().with_env_filter(filter).try_init();
    }
    // `try_init` rather than `init`: a phone with Bluetooth switched off should
    // open to a screen that says so, not fail to launch.
    // The Hugging Face sign-in page, opened over the app rather than out of
    // it: `auth_session` is ASWebAuthenticationSession on Apple platforms and
    // Chrome Custom Tabs on Android. `opener` is the system browser, for the
    // desktops the first does not cover.
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_duck_bond::init())
        .plugin(tauri_plugin_auth_session::init())
        .plugin(tauri_plugin_opener::init());
    // The camera, for a robot's setup-code QR. Phones only; `can_scan` tells
    // the webview whether to offer it.
    #[cfg(mobile)]
    {
        builder = builder.plugin(tauri_plugin_barcode_scanner::init());
    }
    builder = match tauri_plugin_blec::try_init() {
        Ok(plugin) => builder.plugin(plugin),
        Err(e) => {
            eprintln!("blec failed to initialise: {e:?}");
            builder
        }
    };

    builder
        .setup(|app| {
            // Before anything can look a robot's code up.
            setup_code::init();
            // Before the first call: whether an earlier run proved the LAN open.
            wifi_lane::init(app.path().app_data_dir().ok());
            // The session needs the handler and an `AppHandle` to emit link
            // state on, so it is built here rather than at plugin init.
            let handler = tauri_plugin_blec::get_handler()?;
            let events = std::sync::Arc::new(app.handle().clone());
            app.manage(session::Session::new(handler, events));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::select_robot,
            commands::link_mtu,
            media_proxy::open_secure_media,
            media_proxy::ensure_local_network,
            commands::system_info,
            commands::robot_health,
            commands::net_status,
            commands::net_scan,
            commands::net_connect,
            commands::net_forget,
            commands::os_status,
            commands::os_check,
            commands::os_apply,
            commands::os_switch,
            commands::os_set,
            commands::pad_status,
            commands::pad_pair,
            commands::pad_forget,
            commands::system_services,
            commands::account_status,
            commands::account_login,
            commands::account_logout,
            commands::known_robots,
            commands::look_around,
            commands::open_known,
            commands::forget_robot,
            commands::let_go,
            commands::robot_chirp,
            commands::robot_sound,
            commands::robot_play,
            commands::robot_mode,
            commands::system_logs,
            commands::set_name,
            commands::set_looks,
            commands::robot_volume,
            commands::set_volume,
            commands::telemetry_status,
            commands::set_telemetry,
            commands::system_reboot,
            commands::robot_policies,
            commands::robot_vetbook,
            commands::robot_vetbook_note,
            commands::vetbook_share,
            commands::policy_check,
            commands::policy_install,
            commands::policy_search,
            commands::policy_fetch,
            commands::load_policy,
            commands::reset_slot,
            commands::reset_all_policies,
            commands::robot_skills,
            commands::start_driving,
            commands::stop_driving,
            commands::set_skill,
            commands::remove_skill,
            commands::robot_do,
            commands::robot_init,
            commands::robot_reboot_motors,
            commands::robot_rest,
            commands::robot_set_mode,
            commands::robot_enable,
            commands::robot_greeting,
            commands::can_scan,
            photos::photo_list,
            photos::photo_take,
            photos::photo_fetch,
            photos::photo_delete,
            photos::photo_native,
            photos::immersive,
            photos::landscape,
            photos::photo_save,
            photos::photo_share,
            nfc::nfc_write,
            nfc::nfc_read,
            nfc::nfc_hold,
            teleop::teleop_move,
            teleop::teleop_mouth,
            teleop::teleop_stop,
            teleop::teleop_head,
            teleop::teleop_look,
            teleop::teleop_subscribe,
            teleop::teleop_video,
            teleop::teleop_mode,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

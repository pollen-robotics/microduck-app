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
//! | [`remembered`] | which robot this phone opens on, and how it is checked |
//! | [`teleop`] | the lines the webview sends over WebRTC's datachannel |

use tauri::Manager;

mod commands;
mod link;
mod remembered;
mod session;
mod teleop;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // `try_init` rather than `init`: a phone with Bluetooth switched off should
    // open to a screen that says so, not fail to launch.
    let mut builder = tauri::Builder::default();
    builder = match tauri_plugin_blec::try_init() {
        Ok(plugin) => builder.plugin(plugin),
        Err(e) => {
            eprintln!("blec failed to initialise: {e:?}");
            builder
        }
    };

    builder
        .setup(|app| {
            // The session needs the handler and an `AppHandle` to emit link
            // state on, so it is built here rather than at plugin init.
            let handler = tauri_plugin_blec::get_handler()?;
            let events = std::sync::Arc::new(app.handle().clone());
            app.manage(session::Session::new(handler, events));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::scan,
            commands::select_robot,
            commands::link_mtu,
            commands::system_info,
            commands::robot_health,
            commands::net_status,
            commands::net_scan,
            commands::net_connect,
            commands::net_forget,
            commands::update_status,
            commands::update_check,
            commands::update_apply,
            commands::update_watch,
            commands::update_unwatch,
            commands::update_installed,
            commands::update_rollback,
            commands::system_services,
            commands::account_status,
            commands::account_login,
            commands::account_logout,
            commands::remembered_robot,
            commands::resume_robot,
            commands::forget_robot,
            commands::system_logs,
            commands::set_name,
            commands::system_reboot,
            commands::robot_policies,
            commands::policy_check,
            commands::policy_install,
            commands::policy_search,
            commands::policy_fetch,
            commands::load_policy,
            commands::reset_slot,
            commands::reset_all_policies,
            commands::robot_skills,
            commands::stop_driving,
            commands::set_skill,
            commands::remove_skill,
            commands::robot_do,
            commands::robot_init,
            commands::robot_reboot_motors,
            commands::robot_enable,
            commands::robot_greeting,
            commands::update_select,
            commands::update_log,
            commands::update_show,
            teleop::teleop_move,
            teleop::teleop_stop,
            teleop::teleop_head,
            teleop::teleop_look,
            teleop::teleop_subscribe,
            teleop::teleop_video,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

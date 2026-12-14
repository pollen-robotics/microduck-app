//! Android system bonding before the first GATT operation. Noise still authenticates the robot.

#[cfg(target_os = "android")]
static HANDLE: std::sync::OnceLock<tauri::plugin::PluginHandle<tauri::Wry>> =
    std::sync::OnceLock::new();

/// Register the native Android pairing implementation.
pub fn init() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("duck-bond")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            HANDLE
                .set(_api.register_android_plugin("com.pollenrobotics.duckbond", "DuckBondPlugin")?)
                .map_err(|_| "Bluetooth bonding plugin already registered")?;
            Ok(())
        })
        .build()
}

/// Wait for Android's pairing dialog to complete before touching protected GATT attributes.
#[cfg(target_os = "android")]
pub async fn ensure_bond(address: &str) -> Result<(), String> {
    #[derive(serde::Serialize)]
    struct Args<'a> {
        address: &'a str,
    }
    let handle = HANDLE
        .get()
        .ok_or("Bluetooth bonding plugin is unavailable")?;
    handle
        .run_mobile_plugin_async::<()>("ensureBond", Args { address })
        .await
        .map_err(|e| format!("Bluetooth pairing failed: {e}"))
}

/// Ask Android for the local network permission the robot's LAN address needs (API 37+), and wait
/// for the answer. A refusal comes back as the sentence to show the user.
#[cfg(target_os = "android")]
pub async fn ensure_local_network() -> Result<(), String> {
    let handle = HANDLE
        .get()
        .ok_or("Bluetooth bonding plugin is unavailable")?;
    handle
        .run_mobile_plugin_async::<()>("ensureLocalNetwork", ())
        .await
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "android")]
#[derive(serde::Serialize)]
struct PhotoArgs<'a> {
    path: &'a str,
    name: &'a str,
}

/// Put a duck's photo, kept at `path`, in the gallery under Pictures/MicroDuck.
#[cfg(target_os = "android")]
pub async fn save_photo(path: &str, name: &str) -> Result<(), String> {
    let handle = HANDLE.get().ok_or("the photo plugin is unavailable")?;
    handle
        .run_mobile_plugin_async::<()>("savePhoto", PhotoArgs { path, name })
        .await
        .map_err(|e| e.to_string())
}

/// Open the share sheet on a duck's photo, kept at `path`.
#[cfg(target_os = "android")]
pub async fn share_photo(path: &str, name: &str) -> Result<(), String> {
    let handle = HANDLE.get().ok_or("the photo plugin is unavailable")?;
    handle
        .run_mobile_plugin_async::<()>("sharePhoto", PhotoArgs { path, name })
        .await
        .map_err(|e| e.to_string())
}

/// Hold the screen in landscape (`on`), or let it follow the phone again: the drive page.
#[cfg(target_os = "android")]
pub async fn landscape(on: bool) -> Result<(), String> {
    #[derive(serde::Serialize)]
    struct Args {
        on: bool,
    }
    let handle = HANDLE.get().ok_or("the window plugin is unavailable")?;
    handle
        .run_mobile_plugin_async::<()>("landscape", Args { on })
        .await
        .map_err(|e| e.to_string())
}

/// Hide the status and navigation bars (`on`), or show them again: the app's full screen.
#[cfg(target_os = "android")]
pub async fn immersive(on: bool) -> Result<(), String> {
    #[derive(serde::Serialize)]
    struct Args {
        on: bool,
    }
    let handle = HANDLE.get().ok_or("the window plugin is unavailable")?;
    handle
        .run_mobile_plugin_async::<()>("immersive", Args { on })
        .await
        .map_err(|e| e.to_string())
}

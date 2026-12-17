package com.pollenrobotics.duckbond

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.pm.ActivityInfo
import android.content.ContentValues
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.File
import java.io.IOException
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Handler
import android.os.Looper
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class BondArgs { var address: String = "" }

@InvokeArg
class ImmersiveArgs { var on: Boolean = false }

/** A duck's photo the app has kept: the file, and the duck's name for it (its time taken). */
@InvokeArg
class PhotoArgs {
    var path: String = ""
    var name: String = ""
}

/** Where a saved photo goes in the gallery, under Pictures. */
private const val GALLERY_FOLDER = "MicroDuck"

/** Below Android 10 the gallery takes a file only with a storage permission this app does not ask
 *  for; the share sheet still works there. */
const val SAVE_NEEDS_ANDROID_10 =
    "Saving straight to the gallery needs Android 10 or later. Use Share instead, and pick your gallery or files app."

/** The runtime permission Android 17 puts in front of every LAN connection. A string rather than
 *  `Manifest.permission.ACCESS_LOCAL_NETWORK` because this plugin compiles against an SDK that
 *  predates it. */
private const val ACCESS_LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"

/** The API level that enforces it, for apps that target it. Below, INTERNET implies it. */
private const val LOCAL_NETWORK_SDK = 37

/** Said by the app as the drive screen's error, so it names where the switch is. */
const val LOCAL_NETWORK_DENIED =
    "Android is blocking MicroDuck from the local network, so it cannot reach the robot. Allow it in " +
        "Settings → Apps → MicroDuck → Permissions → Nearby devices, then try again."

/** Requests the system pairing dialog; it never accepts a pairing prompt for the user. */
@TauriPlugin(
    permissions = [Permission(strings = [ACCESS_LOCAL_NETWORK], alias = "localNetwork")]
)
class DuckBondPlugin(private val activity: Activity) : Plugin(activity) {
    private val main = Handler(Looper.getMainLooper())
    private var pending: Invoke? = null
    private var receiver: BroadcastReceiver? = null
    private var deadline: Runnable? = null

    private fun finish(error: String? = null) {
        val invoke = pending ?: return
        pending = null
        deadline?.let { main.removeCallbacks(it) }
        deadline = null
        receiver?.let { activity.unregisterReceiver(it) }
        receiver = null
        if (error == null) invoke.resolve() else invoke.reject(error)
    }

    /** Held in landscape (`on`, either way up) while driving, so turning the phone does not
     *  turn the page; back to following the phone otherwise. */
    @Command
    fun landscape(invoke: Invoke) {
        val args = invoke.parseArgs(ImmersiveArgs::class.java)
        activity.runOnUiThread {
            activity.requestedOrientation =
                if (args.on) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            invoke.resolve()
        }
    }

    /**
     * Make sure this app may reach the robot over the LAN, asking the user if it has not been
     * decided. Resolves when granted; rejects with what to do when it is not.
     *
     * It lives in the "Nearby devices" group with the Bluetooth permissions, so a user who granted
     * those is usually not prompted again — but the permission still has to be declared and
     * requested, or Android drops every connection to a local address without a word.
     */
    /** The app in full screen, as a game: the status and navigation bars hidden, a swipe from the
     *  edge showing them for a moment. Without it, phones with the three-button bar have it drawn
     *  over the bottom of the pages, the app being edge to edge. */
    @Command
    fun immersive(invoke: Invoke) {
        val args = invoke.parseArgs(ImmersiveArgs::class.java)
        activity.runOnUiThread {
            val window = activity.window
            val bars = WindowCompat.getInsetsController(window, window.decorView)
            if (args.on) {
                bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                bars.hide(WindowInsetsCompat.Type.systemBars())
            } else {
                bars.show(WindowInsetsCompat.Type.systemBars())
            }
            invoke.resolve()
        }
    }

    @Command
    fun ensureLocalNetwork(invoke: Invoke) {
        if (Build.VERSION.SDK_INT < LOCAL_NETWORK_SDK ||
            getPermissionState("localNetwork") == PermissionState.GRANTED
        ) {
            invoke.resolve()
            return
        }
        requestPermissionForAlias("localNetwork", invoke, "localNetworkAnswered")
    }

    @PermissionCallback
    private fun localNetworkAnswered(invoke: Invoke) {
        if (getPermissionState("localNetwork") == PermissionState.GRANTED) {
            invoke.resolve()
        } else {
            invoke.reject(LOCAL_NETWORK_DENIED)
        }
    }

    /**
     * Put a duck's photo in the phone's gallery, in Pictures/MicroDuck. Through MediaStore, which
     * needs no permission for files the app adds itself (Android 10+). Off the main thread: it is a
     * file copy. The photo is pending until written, so the gallery never shows half of one.
     */
    @Command
    fun savePhoto(invoke: Invoke) {
        val args = invoke.parseArgs(PhotoArgs::class.java)
        if (Build.VERSION.SDK_INT < 29) {
            invoke.reject(SAVE_NEEDS_ANDROID_10)
            return
        }
        Thread {
            try {
                val resolver = activity.contentResolver
                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, "duck-${args.name}.jpg")
                    put(MediaStore.MediaColumns.MIME_TYPE, "image/jpeg")
                    put(
                        MediaStore.MediaColumns.RELATIVE_PATH,
                        "${Environment.DIRECTORY_PICTURES}/$GALLERY_FOLDER"
                    )
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
                val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                    ?: throw IOException("the gallery would not take it")
                try {
                    val out = resolver.openOutputStream(uri)
                        ?: throw IOException("the gallery would not open it for writing")
                    out.use { sink -> File(args.path).inputStream().use { it.copyTo(sink) } }
                    values.clear()
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0)
                    resolver.update(uri, values, null, null)
                } catch (e: Exception) {
                    resolver.delete(uri, null, null)
                    throw e
                }
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject("Could not save the photo: ${e.message ?: e.javaClass.simpleName}")
            }
        }.start()
    }

    /**
     * Open the share sheet on a duck's photo. The kept file is in the app's private storage, which
     * no other app can read, so a copy goes in the cache, under the one folder
     * [DuckBondFileProvider] serves, and the chosen app is granted that file alone. Only the latest
     * share is kept there.
     */
    @Command
    fun sharePhoto(invoke: Invoke) {
        val args = invoke.parseArgs(PhotoArgs::class.java)
        try {
            val dir = File(activity.cacheDir, "shared").apply { mkdirs() }
            dir.listFiles()?.forEach { it.delete() }
            val copy = File(dir, "duck-${args.name}.jpg")
            File(args.path).copyTo(copy, overwrite = true)
            val uri = FileProvider.getUriForFile(
                activity,
                "${activity.packageName}.duckbond.photos",
                copy
            )
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "image/jpeg"
                putExtra(Intent.EXTRA_STREAM, uri)
                // The clip as well as the extra: it is what carries the grant to the chooser's
                // preview and to the app picked.
                clipData = ClipData.newRawUri(null, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.runOnUiThread {
                try {
                    activity.startActivity(Intent.createChooser(send, null))
                    invoke.resolve()
                } catch (e: Exception) {
                    invoke.reject("Could not open the share sheet: ${e.message ?: e.javaClass.simpleName}")
                }
            }
        } catch (e: Exception) {
            invoke.reject("Could not share the photo: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    @SuppressLint("MissingPermission") // blec requests Nearby devices before discovery.
    @Command
    fun ensureBond(invoke: Invoke) {
        val args = invoke.parseArgs(BondArgs::class.java)
        activity.runOnUiThread {
            if (pending != null) {
                invoke.reject("Another Bluetooth pairing request is still pending")
                return@runOnUiThread
            }
            try {
                val adapter = activity.getSystemService(BluetoothManager::class.java).adapter
                if (adapter == null || !adapter.isEnabled) {
                    invoke.reject("Turn on Bluetooth and try again")
                    return@runOnUiThread
                }
                val device = adapter.getRemoteDevice(args.address)
                if (device.bondState == BluetoothDevice.BOND_BONDED) {
                    invoke.resolve()
                    return@runOnUiThread
                }
                pending = invoke
                val watcher = object : BroadcastReceiver() {
                    override fun onReceive(context: Context, intent: Intent) {
                        @Suppress("DEPRECATION")
                        val changed = intent.getParcelableExtra<BluetoothDevice>(BluetoothDevice.EXTRA_DEVICE)
                        if (changed?.address != device.address) return
                        when (intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, BluetoothDevice.ERROR)) {
                            BluetoothDevice.BOND_BONDED -> finish()
                            BluetoothDevice.BOND_NONE -> finish("Pairing was cancelled or failed. Try again and accept Android's pairing prompt.")
                        }
                    }
                }
                val filter = IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED)
                if (Build.VERSION.SDK_INT >= 33) {
                    // Bluetooth broadcasts originate in the privileged Bluetooth system app.
                    activity.registerReceiver(watcher, filter, Context.RECEIVER_EXPORTED)
                } else {
                    activity.registerReceiver(watcher, filter)
                }
                receiver = watcher
                deadline = Runnable { finish("Pairing timed out. Accept Android's pairing prompt and try again.") }
                    .also { main.postDelayed(it, 60_000) }
                // Recheck after registering so a bond completed during setup is not missed.
                if (device.bondState == BluetoothDevice.BOND_BONDED) finish()
                else if (device.bondState != BluetoothDevice.BOND_BONDING && !device.createBond()) {
                    finish("Android could not start pairing. Try again.")
                }
            } catch (e: Exception) {
                if (pending != null) finish("Could not pair: ${e.javaClass.simpleName}")
                else invoke.reject("Could not pair: ${e.javaClass.simpleName}")
            }
        }
    }
}

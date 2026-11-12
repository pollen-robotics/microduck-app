package com.pollenrobotics.duckbond

import android.annotation.SuppressLint
import android.app.Activity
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

    /**
     * Make sure this app may reach the robot over the LAN, asking the user if it has not been
     * decided. Resolves when granted; rejects with what to do when it is not.
     *
     * It lives in the "Nearby devices" group with the Bluetooth permissions, so a user who granted
     * those is usually not prompted again — but the permission still has to be declared and
     * requested, or Android drops every connection to a local address without a word.
     */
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

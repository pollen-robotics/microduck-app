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
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class BondArgs { var address: String = "" }

/** Requests the system pairing dialog; it never accepts a pairing prompt for the user. */
@TauriPlugin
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

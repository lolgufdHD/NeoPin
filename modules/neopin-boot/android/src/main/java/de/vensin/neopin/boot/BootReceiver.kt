package de.vensin.neopin.boot

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.util.Log

// How long the service gets to come up before the phone shows that sharing is paused.
private const val CHECK_AFTER_MS = 5_000L

class BootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    val app = context.applicationContext
    Log.i("NeoPinBoot", "Received ${intent.action}")

    if (!LocationRestart.restart(app)) return

    // The service binds asynchronously. If Android refused it, say so instead of sharing nothing silently.
    val pending = goAsync()
    Handler(Looper.getMainLooper()).postDelayed({
      try {
        if (LocationRestart.serviceRunning(app)) PausedNotice.dismiss(app) else PausedNotice.show(app)
      } finally {
        pending.finish()
      }
    }, CHECK_AFTER_MS)
  }
}

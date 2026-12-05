package de.vensin.neopin.boot

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

private const val CHANNEL = "sharing"
private const val NOTIFICATION_ID = 7002
private const val RED = 0xFFD3171E.toInt()

// Shown when the location service could not come back on its own. Opening the app starts it again,
// and the app takes the notice away once it has (BootModule.dismissPausedNotice).
object PausedNotice {
  fun show(context: Context) {
    val manager = NotificationManagerCompat.from(context)
    if (!manager.areNotificationsEnabled()) return

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(CHANNEL, "Standortfreigabe", NotificationManager.IMPORTANCE_DEFAULT)
      channel.description = "Wenn CNC Tracking deinen Standort nicht mehr sendet"
      (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(channel)
    }

    val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
    }
    val icon = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
      .takeIf { it != 0 } ?: context.applicationInfo.icon

    val builder = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(icon)
      .setColor(RED)
      .setContentTitle("Standortfreigabe pausiert")
      .setContentText("Tippe, um deinen Standort wieder zu senden.")
      .setCategory(NotificationCompat.CATEGORY_STATUS)
      .setAutoCancel(true)
    open?.let {
      builder.setContentIntent(
        PendingIntent.getActivity(context, NOTIFICATION_ID, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      )
    }
    try {
      manager.notify(NOTIFICATION_ID, builder.build())
    } catch (e: SecurityException) {
      Log.w("NeoPinBoot", "Paused notice not allowed", e)
    }
  }

  fun dismiss(context: Context) {
    NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID)
  }
}

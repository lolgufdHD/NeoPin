package de.cnctracking.app.alerts

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

// An alert from the Regie: "Lena wurde gefasst", or a message.
class AlertContent : Record {
  @Field val id: String = ""
  @Field val kind: String = "message"
  @Field val title: String = ""
  @Field val body: String = ""
  // Where the alert screen confirms "seen" by itself when OK is pressed, also without the app.
  @Field val ackUrl: String? = null
  @Field val ackHeaders: Map<String, String>? = null
}

internal const val CHANNEL = "alerts"
private const val RED = 0xFFD3171E.toInt()

// The big alerts: a high-priority notification whose full-screen intent opens AlertActivity over
// the lock screen, and the checks the setup screen needs (full-screen permission, battery optimisation).
class AlertsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NeoPinAlerts")
    Events("onSeen")

    OnCreate {
      AlertActivity.seenListener = { id -> sendEvent("onSeen", mapOf("id" to id)) }
    }

    OnDestroy {
      AlertActivity.seenListener = null
    }

    // "shown", "denied" (notifications off) or "failed".
    AsyncFunction("show") { alert: AlertContent -> show(alert) }

    AsyncFunction("dismiss") { id: String ->
      val context = appContext.reactContext ?: return@AsyncFunction
      NotificationManagerCompat.from(context).cancel(notificationId(id))
    }

    Function("notificationsEnabled") {
      val context = appContext.reactContext ?: return@Function false
      NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    // Android 14 and newer only lets the alert cover the lock screen once the person allowed it.
    Function("canUseFullScreenIntent") {
      val context = appContext.reactContext ?: return@Function false
      if (Build.VERSION.SDK_INT < 34) return@Function true
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      manager.canUseFullScreenIntent()
    }

    Function("isIgnoringBatteryOptimizations") {
      val context = appContext.reactContext ?: return@Function false
      val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
      power.isIgnoringBatteryOptimizations(context.packageName)
    }

    // The system dialog "Allow NeoPin to always run in the background?".
    Function("requestIgnoreBatteryOptimizations") {
      val context = appContext.reactContext ?: return@Function false
      open(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${context.packageName}"))) ||
        open(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
    }

    Function("openFullScreenIntentSettings") {
      val context = appContext.reactContext ?: return@Function false
      if (Build.VERSION.SDK_INT >= 34) {
        open(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${context.packageName}")))
      } else {
        open(appDetails(context))
      }
    }

    Function("openNotificationSettings") {
      val context = appContext.reactContext ?: return@Function false
      if (Build.VERSION.SDK_INT >= 26) {
        open(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
      } else {
        open(appDetails(context))
      }
    }

    Function("openAppSettings") {
      val context = appContext.reactContext ?: return@Function false
      open(appDetails(context))
    }
  }

  private fun appDetails(context: Context) =
    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))

  private fun open(intent: Intent): Boolean {
    val activity = appContext.currentActivity
    return try {
      if (activity != null) activity.startActivity(intent)
      else {
        val context = appContext.reactContext ?: return false
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
      true
    } catch (e: Exception) {
      false
    }
  }

  private fun show(alert: AlertContent): String {
    val context = appContext.reactContext ?: return "failed"
    val manager = NotificationManagerCompat.from(context)
    if (!manager.areNotificationsEnabled()) return "denied"
    ensureChannel(context)

    val id = notificationId(alert.id)
    val screen = AlertActivity.intent(context, alert, id)
    val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    val fullScreen = PendingIntent.getActivity(context, id, screen, flags)

    val notification = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(smallIcon(context))
      .setColor(RED)
      .setContentTitle(alert.title)
      .setContentText(alert.body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(alert.body))
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setAutoCancel(true)
      .setContentIntent(fullScreen)
      .setFullScreenIntent(fullScreen, true)
      .build()

    return try {
      manager.notify(id, notification)
      // While the phone is unlocked and in use Android shows a heads-up instead of the full screen.
      // The alert screen is opened directly then, from the foreground or from a running service.
      tryOpenDirectly(context, screen)
      "shown"
    } catch (e: SecurityException) {
      "denied"
    }
  }

  private fun tryOpenDirectly(context: Context, screen: Intent) {
    val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    if (!power.isInteractive) return
    try {
      val activity = appContext.currentActivity
      if (activity != null) activity.startActivity(screen)
      else context.startActivity(screen)
    } catch (e: Exception) {
      // Android blocks activity starts from the background; the heads-up stays.
    }
  }

  private fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < 26) return
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (manager.getNotificationChannel(CHANNEL) != null) return
    val channel = NotificationChannel(CHANNEL, "Meldungen der Regie", NotificationManager.IMPORTANCE_HIGH).apply {
      description = "Gefasst, Nachrichten und Anweisungen der Regie als großes Pop-up"
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 500, 250, 500, 250, 900)
      enableLights(true)
      lightColor = RED
      lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
      setBypassDnd(true)
      setSound(
        RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
        AudioAttributes.Builder()
          .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
          .build()
      )
    }
    manager.createNotificationChannel(channel)
  }
}

// The same alert always gets the same notification, so a second delivery replaces the first.
internal fun notificationId(alertId: String) = 0x4E00000 + (alertId.hashCode() and 0xFFFFF)

// The monochrome icon expo-notifications puts into the app, else a system one.
@android.annotation.SuppressLint("DiscouragedApi")
private fun smallIcon(context: Context): Int {
  val own = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
  return if (own != 0) own else android.R.drawable.ic_dialog_alert
}

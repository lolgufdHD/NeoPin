package de.cnctracking.app.alerts

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.TypedValue
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationManagerCompat
import java.net.HttpURLConnection
import java.net.URL

// The alert over everything, also over the lock screen: what happened in big letters and one
// button. OK confirms "seen" to the server by itself, so it works while the app's JavaScript sleeps.
class AlertActivity : Activity() {
  companion object {
    var seenListener: ((String) -> Unit)? = null

    private const val EXTRA_ID = "id"
    private const val EXTRA_KIND = "kind"
    private const val EXTRA_TITLE = "title"
    private const val EXTRA_BODY = "body"
    private const val EXTRA_ACK_URL = "ackUrl"
    private const val EXTRA_ACK_HEADERS = "ackHeaders"
    private const val EXTRA_NOTIFICATION = "notification"

    fun intent(context: Context, alert: AlertContent, notificationId: Int): Intent {
      val headers = Bundle()
      alert.ackHeaders?.forEach { (key, value) -> headers.putString(key, value) }
      return Intent(context, AlertActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        .putExtra(EXTRA_ID, alert.id)
        .putExtra(EXTRA_KIND, alert.kind)
        .putExtra(EXTRA_TITLE, alert.title)
        .putExtra(EXTRA_BODY, alert.body)
        .putExtra(EXTRA_ACK_URL, alert.ackUrl)
        .putExtra(EXTRA_ACK_HEADERS, headers)
        .putExtra(EXTRA_NOTIFICATION, notificationId)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (Build.VERSION.SDK_INT >= 27) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    render(intent)
  }

  // A second alert while this one is up replaces it; the first stays in the notification shade.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    render(intent)
  }

  private fun dp(value: Float) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, resources.displayMetrics).toInt()

  private fun render(intent: Intent) {
    val id = intent.getStringExtra(EXTRA_ID) ?: ""
    val kind = intent.getStringExtra(EXTRA_KIND) ?: "message"
    val tone = when (kind) {
      "caught" -> Color.parseColor("#B3121A")
      "released" -> Color.parseColor("#1D5FB8")
      else -> Color.parseColor("#14171F")
    }
    val kicker = when (kind) {
      "caught" -> "GEFASST"
      "released" -> "WIEDER IM SPIEL"
      else -> "NACHRICHT DER REGIE"
    }

    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setBackgroundColor(tone)
      setPadding(dp(28f), dp(48f), dp(28f), dp(40f))
    }
    root.addView(TextView(this).apply {
      text = kicker
      setTextColor(Color.argb(200, 255, 255, 255))
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
      letterSpacing = 0.15f
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
    })
    root.addView(TextView(this).apply {
      text = intent.getStringExtra(EXTRA_TITLE) ?: ""
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 40f)
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
      setPadding(0, dp(18f), 0, dp(12f))
    })
    root.addView(TextView(this).apply {
      text = intent.getStringExtra(EXTRA_BODY) ?: ""
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 26f)
      gravity = Gravity.CENTER
    }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f).apply { topMargin = dp(8f) })
    root.addView(Button(this).apply {
      text = "OK"
      setTextColor(tone)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 24f)
      typeface = Typeface.DEFAULT_BOLD
      isAllCaps = false
      background = GradientDrawable().apply {
        setColor(Color.WHITE)
        cornerRadius = dp(18f).toFloat()
      }
      setOnClickListener { confirm(intent, id) }
    }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(76f)))
    setContentView(root)
    vibrate()
  }

  private fun confirm(intent: Intent, id: String) {
    NotificationManagerCompat.from(this).cancel(intent.getIntExtra(EXTRA_NOTIFICATION, 0))
    val url = intent.getStringExtra(EXTRA_ACK_URL)
    val headers = intent.getBundleExtra(EXTRA_ACK_HEADERS)
    if (!url.isNullOrEmpty()) Thread { postSeen(url, headers) }.start()
    seenListener?.invoke(id)
    finish()
  }

  private fun postSeen(url: String, headers: Bundle?) {
    try {
      val connection = URL(url).openConnection() as HttpURLConnection
      connection.requestMethod = "POST"
      connection.connectTimeout = 8000
      connection.readTimeout = 8000
      connection.doOutput = true
      connection.setRequestProperty("Content-Type", "application/json")
      headers?.keySet()?.forEach { key -> headers.getString(key)?.let { connection.setRequestProperty(key, it) } }
      connection.outputStream.use { it.write("{\"state\":\"seen\"}".toByteArray()) }
      connection.responseCode
      connection.disconnect()
    } catch (e: Exception) {
      // Offline: the server shows the alert as delivered but not seen.
    }
  }

  private fun vibrate() {
    val pattern = longArrayOf(0, 500, 250, 500, 250, 900)
    try {
      val vibrator = if (Build.VERSION.SDK_INT >= 31) {
        (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
      } else {
        @Suppress("DEPRECATION")
        getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
      }
      if (Build.VERSION.SDK_INT >= 26) {
        vibrator.vibrate(VibrationEffect.createWaveform(pattern, -1))
      } else {
        @Suppress("DEPRECATION")
        vibrator.vibrate(pattern, -1)
      }
    } catch (e: Exception) {
      // no vibrator
    }
  }
}

package app.lite.restnotification

import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import java.lang.ref.WeakReference

private const val CHANNEL_ID = "rest_timer_alerts"
// A channel's vibration is fixed once it exists, and this one never vibrated.
private const val OLD_CHANNEL_ID = "rest_timer"
private const val NOTIFICATION_ID = 1
private val VIBRATION = longArrayOf(0, 300, 200, 300)

/** One rest, in epoch ms. The phases are the ones in packages/core/src/rest-timer.ts. */
internal data class Rest(
  val startedAt: Long,
  val endsAt: Long,
  val overAt: Long,
  val goneAt: Long,
  val countUp: Boolean
) {
  fun writeTo(intent: Intent): Intent = intent
    .putExtra("times", longArrayOf(startedAt, endsAt, overAt, goneAt))
    .putExtra("countUp", countUp)

  companion object {
    fun readFrom(intent: Intent): Rest? {
      val t = intent.getLongArrayExtra("times") ?: return null
      return Rest(t[0], t[1], t[2], t[3], intent.getBooleanExtra("countUp", false))
    }
  }
}

/**
 * Keeps the notification on the rest's current phase without JS. An alarm starts [RestAlarmReceiver]
 * when the next phase begins, also under Doze and after Android ended the process. The rest travels
 * in the alarm's intent, so nothing is stored here. The system chronometer draws the time.
 */
internal object RestAlerts {
  /** Null in a process Android started for the alarm. */
  private var app: WeakReference<ReactContext>? = null
  /** What JS set last. Means nothing until `app` is there. */
  private var current: Rest? = null

  /** JS started, moved or ended (null) the rest. The user did that, so it never vibrates. */
  @Synchronized
  fun set(context: ReactContext, rest: Rest?) {
    app = WeakReference(context)
    current = rest
    update(context, rest, vibrate = false)
  }

  @Synchronized
  fun onAlarm(context: Context, rest: Rest) {
    // JS changed the rest while this alarm was on its way.
    if (app != null && rest != current) return
    // In front, JS plays the haptic. AppState in JS reads the same state.
    val inFront = app?.get()?.lifecycleState == LifecycleState.RESUMED
    update(context, rest, vibrate = !inFront)
  }

  private fun update(context: Context, rest: Rest?, vibrate: Boolean) {
    val now = System.currentTimeMillis()
    val live = rest?.takeIf { now < it.goneAt }
    schedule(context, live, now)
    if (live == null) NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID)
    // Still resting after an alarm means the phone's clock was set back.
    else notify(context, live, now, vibrate && now >= live.endsAt)
  }

  /** One alarm at a time, for the next phase. It replaces or cancels the one before. */
  private fun schedule(context: Context, rest: Rest?, now: Long) {
    val alarms = context.getSystemService(AlarmManager::class.java)
    val intent = Intent(context, RestAlarmReceiver::class.java)
      .addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
    rest?.writeTo(intent)
    val pending = PendingIntent.getBroadcast(
      context, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
    val at = when {
      rest == null || now >= rest.overAt -> return alarms.cancel(pending)
      now < rest.endsAt -> rest.endsAt
      else -> rest.overAt
    }
    alarms.setExactOrLate(at, pending)
  }

  private fun notify(context: Context, rest: Rest, now: Long, vibrate: Boolean) {
    val manager = NotificationManagerCompat.from(context)
    // Missing permission (Android 13+, not yet granted): the in-app rest bar still works.
    if (!manager.areNotificationsEnabled()) return
    createChannel(manager)
    val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE)
    }
    val resting = now < rest.endsAt
    val over = now >= rest.overAt
    // Android 15+ plays an app's second alert within a minute at 30% strength, unless it is an alarm
    // or timer. That category also gets past Do Not Disturb, so it is used only while that is off.
    val timer = vibrate &&
      manager.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL
    val builder = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.drawable.rest_timer_24)
      .setContentTitle(if (resting) "Resting" else if (over) "Rest over" else "Ready")
      .setContentIntent(open)
      .setCategory(
        if (timer) NotificationCompat.CATEGORY_ALARM else NotificationCompat.CATEGORY_STOPWATCH
      )
      // The default, private, hides the time on a secure lock screen.
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setSilent(!vibrate)
      // Before channels (Android 7), the notification carries the vibration.
      .setVibrate(VIBRATION)
      .setShowWhen(true)
      .setWhen(if (rest.countUp) rest.startedAt else if (resting) rest.endsAt else rest.overAt)
      .setUsesChronometer(true)
      .setChronometerCountDown(!rest.countUp && !over)
      .setRequestPromotedOngoing(true)
      .setTimeoutAfter(rest.goneAt - now)
    try {
      manager.notify(NOTIFICATION_ID, builder.build())
    } catch (_: SecurityException) {
      // Permission revoked between the check and the post. Same as not granted.
    }
  }

  private fun createChannel(manager: NotificationManagerCompat) {
    // Someone who silenced or blocked the old channel keeps that choice.
    val importance = manager.getNotificationChannelCompat(OLD_CHANNEL_ID)?.importance
      ?: NotificationManagerCompat.IMPORTANCE_DEFAULT
    manager.createNotificationChannel(
      NotificationChannelCompat.Builder(CHANNEL_ID, importance)
        .setName("Rest timer")
        .setVibrationPattern(VIBRATION)
        .setSound(null, null)
        .build()
    )
    manager.deleteNotificationChannel(OLD_CHANNEL_ID)
  }
}

/** Only Android 12 and 12L let the user turn exact alarms off. The alert may then be late. */
internal fun AlarmManager.setExactOrLate(at: Long, pending: PendingIntent) {
  if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || canScheduleExactAlarms())
    setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending)
  else setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending)
}

/** Runs when a phase begins. */
class RestAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    Rest.readFrom(intent)?.let { RestAlerts.onAlarm(context, it) }
  }
}

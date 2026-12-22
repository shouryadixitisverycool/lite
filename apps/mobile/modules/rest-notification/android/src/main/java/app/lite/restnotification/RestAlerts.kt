package app.lite.restnotification

import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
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
private const val STOP_ACTION = "app.lite.rest.STOP"
private const val MORE_ACTION = "app.lite.rest.MORE"
/** Tells a running JS to read the change. In src/ui/rest-notification.android.ts too. */
private const val CHANGED_EVENT = "restNotificationChanged"
private val VIBRATION = longArrayOf(0, 300, 200, 300)

/**
 * Keeps the notification on the rest's current phase without JS. An alarm starts [RestAlarmReceiver]
 * when the next phase begins, also under Doze and after Android ended the process. The notification's
 * buttons work the same way, through [RestActionReceiver]. Both use the rest in [RestStore], never one
 * from an intent, which may be out of date. The system chronometer draws the time.
 */
internal object RestAlerts {
  /** Null in a process Android started for the alarm. */
  private var app: WeakReference<ReactContext>? = null
  /**
   * JS started, moved or ended (null) the rest. The user did that, so it never vibrates.
   * A press JS hasn't read yet wins over the rest it replaced: JS is about to catch up.
   */
  @Synchronized
  fun set(context: ReactContext, rest: Rest?) {
    app = WeakReference(context)
    val store = RestStore(context)
    val change = store.change
    if (rest != null && change?.replaces(rest) == true) return
    store.save(rest, change?.takeIf { it.madeOf(rest) })
    update(context, rest, vibrate = false)
  }

  @Synchronized
  fun changeJson(context: ReactContext): String {
    // From here on JS hears about each press.
    app = WeakReference(context)
    return RestStore(context).changeJson
  }

  /** JS saved this change. A press since then made another one, which stays. */
  @Synchronized
  fun acknowledge(context: Context, json: String) {
    val store = RestStore(context)
    if (store.changeJson == json) store.save(store.rest, null)
  }

  @Synchronized
  fun onAlarm(context: Context) {
    val rest = RestStore(context).rest ?: return
    // In front, JS plays the haptic. AppState in JS reads the same state.
    val inFront = app?.get()?.lifecycleState == LifecycleState.RESUMED
    update(context, rest, vibrate = !inFront)
  }

  /** Stop or "+1 min" on the notification. */
  @Synchronized
  fun onPress(context: Context, stop: Boolean) {
    val store = RestStore(context)
    val rest = store.rest ?: return update(context, null, vibrate = false)
    val next = if (stop) null else rest.plusMinute(System.currentTimeMillis())
    store.save(next, RestChange.of(store.change, rest, next))
    update(context, next, vibrate = false)
    app?.get()?.takeIf { it.hasActiveReactInstance() }?.emitDeviceEvent(CHANGED_EVENT)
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
    val pending = PendingIntent.getBroadcast(
      context, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
    val at = rest?.nextAlertAt(now) ?: return alarms.cancel(pending)
    alarms.setExactOrLate(at, pending)
  }

  private fun notify(context: Context, rest: Rest, now: Long, vibrate: Boolean) {
    val manager = NotificationManagerCompat.from(context)
    // Missing permission (Android 13+, not yet granted): the in-app rest bar still works.
    if (!manager.areNotificationsEnabled()) return
    createChannel(manager)
    val open = PendingIntent.getActivity(
      context,
      0,
      Intent(Intent.ACTION_VIEW, Uri.parse("lite://workout")).setPackage(context.packageName),
      PendingIntent.FLAG_IMMUTABLE
    )
    val resting = now < rest.endsAt
    val over = now >= rest.overAt
    // Android 15+ plays an app's second alert within a minute at 30% strength, unless it is an alarm
    // or timer. That category also gets past Do Not Disturb, so it is used only while that is off.
    val timer = vibrate &&
      manager.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL
    val builder = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.drawable.rest_timer_24)
      .setContentTitle(if (resting) "Resting" else if (over) "Rest over" else "Ready")
      .setContentText(rest.label.ifEmpty { null })
      .setContentIntent(open)
      .addAction(0, "Stop", press(context, STOP_ACTION))
      .addAction(0, "+1 min", press(context, MORE_ACTION))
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

  private fun press(context: Context, action: String) = PendingIntent.getBroadcast(
    context,
    0,
    Intent(context, RestActionReceiver::class.java)
      .setAction(action)
      .addFlags(Intent.FLAG_RECEIVER_FOREGROUND),
    PendingIntent.FLAG_IMMUTABLE
  )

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
  override fun onReceive(context: Context, intent: Intent) = RestAlerts.onAlarm(context)
}

/** Runs when someone presses a button on the notification. */
class RestActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = when (intent.action) {
    STOP_ACTION -> RestAlerts.onPress(context, stop = true)
    MORE_ACTION -> RestAlerts.onPress(context, stop = false)
    else -> Unit
  }
}

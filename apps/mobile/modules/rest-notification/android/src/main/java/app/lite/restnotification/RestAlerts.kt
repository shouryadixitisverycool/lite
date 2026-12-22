package app.lite.restnotification

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import java.lang.ref.WeakReference

/** Channels of earlier versions. The ones now are in [AlertSettings.channelId]. */
private val OLD_CHANNEL_IDS = listOf("rest_timer", "rest_timer_alerts")
private const val NOTIFICATION_ID = 1
private const val STOP_ACTION = "app.lite.rest.STOP"
private const val MORE_ACTION = "app.lite.rest.MORE"
/** Tells a running JS to read the change. In src/ui/rest-notification.android.ts too. */
private const val CHANGED_EVENT = "restNotificationChanged"
/** Two short pulses. The gap at the end keeps a repeat from running into them. */
private val SHORT_VIBRATION = longArrayOf(0, 300, 200, 300, 700)
/** Three of a second each, with the gap at the start. */
private val LONG_VIBRATION = longArrayOf(300, 1000, 300, 1000, 300, 1000)

/**
 * Keeps the notification on the rest's current phase without JS. An alarm starts [RestAlarmReceiver]
 * when the next phase begins, also under Doze and after Android ended the process. The notification's
 * buttons work the same way, through [RestActionReceiver]. Both use the rest in [RestStore], never one
 * from an intent, which may be out of date. The system chronometer draws the time.
 */
internal object RestAlerts {
  /** Null in a process Android started for the alarm. */
  private var app: WeakReference<ReactContext>? = null
  /** What this process last put on the lock screen. */
  private var posted: Posted? = null

  /**
   * JS started, moved or ended (null) the rest. The user did that, so it is silent, and stops an
   * alert that still rings. With `began`, JS says instead that the next phase began in front. True
   * when the notification vibrates for that, so JS needn't.
   */
  @Synchronized
  fun set(context: ReactContext, rest: Rest?, began: Boolean): Boolean {
    app = WeakReference(context)
    val store = RestStore(context)
    val announce =
      if (began && rest != null) store.alerts.announce(inFront = true, posted = isPosted(rest))
      else Announce.SILENT
    if (announce != Announce.NOTHING) show(context, store, rest, announce == Announce.ALERT)
    return began && store.alerts.vibration && store.alerts.alertsInFront && canVibrate(context, store.alerts)
  }

  private fun show(context: Context, store: RestStore, rest: Rest?, alert: Boolean) {
    val state = store.state.set(rest)
    // JS is behind a press. The notification shows that already.
    if (state.rest != rest) return
    store.state = state
    update(context, rest, alert)
  }

  /** Also ends an alert that rings by the settings before. */
  @Synchronized
  fun setAlerts(context: Context, alerts: AlertSettings) {
    val store = RestStore(context)
    store.alerts = alerts
    if (isRinging(context)) update(context, store.state.rest, alert = false)
  }

  @Synchronized
  fun changeJson(context: ReactContext): String {
    // From here on JS hears about each press.
    app = WeakReference(context)
    return RestStore(context).changeJson
  }

  @Synchronized
  fun acknowledge(context: Context, json: String) {
    val store = RestStore(context)
    store.state = store.state.acknowledge(store.parseChange(json))
  }

  @Synchronized
  fun onAlarm(context: Context) {
    val store = RestStore(context)
    val rest = store.state.rest ?: return
    // In front, JS plays the haptic. AppState in JS reads the same state.
    val inFront = app?.get()?.lifecycleState == LifecycleState.RESUMED
    val announce = store.alerts.announce(inFront, isPosted(rest))
    if (announce != Announce.NOTHING) update(context, rest, announce == Announce.ALERT)
  }

  private fun isPosted(rest: Rest) = posted == Posted(rest, rest.phase(System.currentTimeMillis()))

  /** Asks Android, because the process that started it may be gone. */
  private fun isRinging(context: Context) =
    context.getSystemService(NotificationManager::class.java).activeNotifications.any {
      it.id == NOTIFICATION_ID && it.notification.flags and Notification.FLAG_INSISTENT != 0
    }

  /** False when the user turned it off in Android's settings. */
  private fun canVibrate(context: Context, alerts: AlertSettings): Boolean {
    val manager = NotificationManagerCompat.from(context)
    if (!manager.areNotificationsEnabled()) return false
    // None before Android 8, where the notification itself vibrates.
    val channel = manager.getNotificationChannelCompat(alerts.channelId) ?: return true
    return channel.shouldVibrate() && channel.importance >= NotificationManagerCompat.IMPORTANCE_DEFAULT
  }

  /** Stop or "+1 min" on the notification. */
  @Synchronized
  fun onPress(context: Context, stop: Boolean) {
    val store = RestStore(context)
    store.state = store.state.press(stop, System.currentTimeMillis())
    update(context, store.state.rest, alert = false)
    app?.get()?.takeIf { it.hasActiveReactInstance() }?.emitDeviceEvent(CHANGED_EVENT)
  }

  private fun update(context: Context, rest: Rest?, alert: Boolean) {
    val now = System.currentTimeMillis()
    val live = rest?.takeIf { now < it.goneAt }
    schedule(context, live, now)
    posted = live?.let { Posted(it, it.phase(now)) }
    if (live == null) NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID)
    // Still resting after an alarm means the phone's clock was set back.
    else notify(context, live, now, alert && now >= live.endsAt)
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

  private fun notify(context: Context, rest: Rest, now: Long, alert: Boolean) {
    val manager = NotificationManagerCompat.from(context)
    // Missing permission (Android 13+, not yet granted): the in-app rest bar still works.
    if (!manager.areNotificationsEnabled()) return
    val alerts = RestStore(context).alerts
    createChannel(manager, alerts)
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
    val timer = alert &&
      manager.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL
    val builder = NotificationCompat.Builder(context, alerts.channelId)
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
      .setSilent(!alert)
      // Before channels (Android 7), the notification carries these three.
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setVibrate(if (alerts.vibration) pattern(alerts) else null)
      .setSound(if (alerts.sound) Settings.System.DEFAULT_NOTIFICATION_URI else null)
      .setShowWhen(true)
      .setWhen(if (rest.countUp) rest.startedAt else if (resting) rest.endsAt else rest.overAt)
      .setUsesChronometer(true)
      .setChronometerCountDown(!rest.countUp && !over)
      .setRequestPromotedOngoing(true)
      .setTimeoutAfter(rest.goneAt - now)
    val notification = builder.build()
    // Until someone opens the shade or the app, or presses a button.
    if (alert && alerts.keepRinging) notification.flags = notification.flags or Notification.FLAG_INSISTENT
    // A silent update leaves the one before ringing. Taking it away first ends that.
    if (!alert && isRinging(context)) manager.cancel(NOTIFICATION_ID)
    try {
      manager.notify(NOTIFICATION_ID, notification)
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

  private fun pattern(alerts: AlertSettings) =
    if (alerts.longVibration) LONG_VIBRATION else SHORT_VIBRATION

  /** Made when first used, so Android's settings list only the ones someone picked. */
  private fun createChannel(manager: NotificationManagerCompat, alerts: AlertSettings) {
    if (manager.getNotificationChannelCompat(alerts.channelId) != null) return
    // Someone who silenced or blocked the rest timer before keeps that choice.
    val lowered = OLD_CHANNEL_IDS
      .mapNotNull { manager.getNotificationChannelCompat(it)?.importance }
      .filter { it < NotificationManagerCompat.IMPORTANCE_DEFAULT }
      .minOrNull()
    val channel = NotificationChannelCompat
      .Builder(alerts.channelId, lowered ?: NotificationManagerCompat.IMPORTANCE_HIGH)
      .setName(alerts.channelName)
    // Someone may have turned off only the vibration of the one before.
    val vibrated = manager.getNotificationChannelCompat(OLD_CHANNEL_IDS.last())?.shouldVibrate()
    if (alerts.vibration && vibrated != false) channel.setVibrationPattern(pattern(alerts))
    // Without this line a channel gets the phone's notification sound.
    if (!alerts.sound) channel.setSound(null, null)
    manager.createNotificationChannel(channel.build())
    OLD_CHANNEL_IDS.forEach(manager::deleteNotificationChannel)
  }
}

/** Only Android 12 and 12L let the user turn exact alarms off. */
internal fun AlarmManager.exactAllowed() =
  Build.VERSION.SDK_INT < Build.VERSION_CODES.S || canScheduleExactAlarms()

/** Without exact alarms the alert may be late. */
internal fun AlarmManager.setExactOrLate(at: Long, pending: PendingIntent) {
  if (exactAllowed())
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

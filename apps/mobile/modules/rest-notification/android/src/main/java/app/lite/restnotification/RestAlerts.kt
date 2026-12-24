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
private const val STOP_ACTION = "app.lite.rest.STOP"
private const val MORE_ACTION = "app.lite.rest.MORE"
/** On alarm and button intents: the [Side.id] they are for. */
private const val SIDE_EXTRA = "side"
/** Tells a running JS to read the change. In src/ui/rest-notification.android.ts too. */
private const val CHANGED_EVENT = "restNotificationChanged"

/**
 * Keeps each side's notification on its rest's current phase without JS. An alarm starts [RestAlarmReceiver]
 * when the next phase begins, also under Doze and after Android ended the process. The notification's
 * buttons work the same way, through [RestActionReceiver]. Both use the rest in [RestStore], never one
 * from an intent, which may be out of date. The system chronometer draws the time.
 */
internal object RestAlerts {
  /** Null in a process Android started for the alarm. */
  private var app: WeakReference<ReactContext>? = null
  /** What this process last put on the lock screen. */
  private val posted = mutableMapOf<Side, Posted>()

  /**
   * JS started, moved or ended (null) a side's rest. The user did that, so it is silent, and stops
   * an alert that still rings, on the other side too. With `began`, JS says instead that the next
   * phase began in front. True when the notification vibrates for that, so JS needn't.
   */
  @Synchronized
  fun set(context: ReactContext, side: Side, rest: Rest?, began: Boolean): Boolean {
    app = WeakReference(context)
    val store = RestStore(context, side)
    val announce = if (began && rest != null) announce(store, side, rest, inFront = true) else Announce.SILENT
    if (!began) silence(context, Side.entries - side)
    if (announce != Announce.NOTHING) show(context, store, side, rest, announce == Announce.ALERT)
    return began && rest?.alerts(System.currentTimeMillis()) == true &&
      store.alerts.vibration && store.alerts.alertsInFront && canVibrate(context, store.alerts)
  }

  private fun announce(store: RestStore, side: Side, rest: Rest, inFront: Boolean): Announce {
    val now = System.currentTimeMillis()
    return store.alerts.announce(inFront, posted[side] == Posted(rest, rest.phase(now)), rest.alerts(now))
  }

  /** Ends the alerts that still ring on these sides. Their notifications stay. */
  private fun silence(context: Context, sides: Iterable<Side>) {
    for (side in sides)
      if (isRinging(context, side)) update(context, side, RestStore(context, side).state.rest, alert = false)
  }

  private fun show(context: Context, store: RestStore, side: Side, rest: Rest?, alert: Boolean) {
    val state = store.state.set(rest)
    // JS is behind a press. The notification shows that already.
    if (state.rest != rest) return
    store.state = state
    update(context, side, rest, alert)
  }

  /** Also ends an alert that rings by the settings before. */
  @Synchronized
  fun setAlerts(context: Context, alerts: AlertSettings) {
    RestStore(context, Side.EVEN).alerts = alerts
    silence(context, Side.entries)
  }

  @Synchronized
  fun changeJson(context: ReactContext, side: Side): String {
    // From here on JS hears about each press.
    app = WeakReference(context)
    return RestStore(context, side).changeJson
  }

  @Synchronized
  fun acknowledge(context: Context, side: Side, json: String) {
    val store = RestStore(context, side)
    store.state = store.state.acknowledge(store.parseChange(json))
  }

  @Synchronized
  fun onAlarm(context: Context, side: Side) {
    val store = RestStore(context, side)
    val rest = store.state.rest ?: return
    // In front, JS plays the haptic. AppState in JS reads the same state.
    val inFront = app?.get()?.lifecycleState == LifecycleState.RESUMED
    val announce = announce(store, side, rest, inFront)
    if (announce != Announce.NOTHING) update(context, side, rest, announce == Announce.ALERT)
  }

  /** Asks Android, because the process that started it may be gone. */
  private fun isRinging(context: Context, side: Side) =
    context.getSystemService(NotificationManager::class.java).activeNotifications.any {
      it.id == side.notificationId && it.notification.flags and Notification.FLAG_INSISTENT != 0
    }

  /** False when the user turned it off in Android's settings, or Do Not Disturb mutes it. */
  private fun canVibrate(context: Context, alerts: AlertSettings): Boolean {
    val manager = NotificationManagerCompat.from(context)
    if (!manager.areNotificationsEnabled()) return false
    // None before Android 8, where the notification itself vibrates.
    val channel = manager.getNotificationChannelCompat(alerts.channelId)
    val filter = manager.currentInterruptionFilter
    val heard = getsPastDoNotDisturb(
      off = filter == NotificationManager.INTERRUPTION_FILTER_ALL || Quiet.isAlone(context),
      priorityOnly = filter == NotificationManager.INTERRUPTION_FILTER_PRIORITY,
      allowed = channel?.canBypassDnd() == true
    )
    if (!heard) return false
    return channel == null || channel.shouldVibrate() && channel.importance >= NotificationManagerCompat.IMPORTANCE_DEFAULT
  }

  /** Stop or "+1 min" on the notification. */
  @Synchronized
  fun onPress(context: Context, side: Side, stop: Boolean) {
    val store = RestStore(context, side)
    store.state = store.state.press(stop, System.currentTimeMillis())
    update(context, side, store.state.rest, alert = false)
    app?.get()?.takeIf { it.hasActiveReactInstance() }?.emitDeviceEvent(CHANGED_EVENT)
  }

  private fun update(context: Context, side: Side, rest: Rest?, alert: Boolean) {
    val now = System.currentTimeMillis()
    val live = rest?.takeIf { now < it.goneAt }
    schedule(context, side, live, now)
    if (live == null) posted.remove(side) else posted[side] = Posted(live, live.phase(now))
    if (live == null) NotificationManagerCompat.from(context).cancel(side.notificationId)
    // Still resting after an alarm means the phone's clock was set back.
    else notify(context, side, live, now, alert && now >= live.endsAt)
  }

  /** One alarm at a time for each side, for its next phase. It replaces or cancels the one before. */
  private fun schedule(context: Context, side: Side, rest: Rest?, now: Long) {
    val alarms = context.getSystemService(AlarmManager::class.java)
    val intent = Intent(context, RestAlarmReceiver::class.java)
      .putExtra(SIDE_EXTRA, side.id)
      .addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
    // Extras don't tell two of these apart, the request code does.
    val pending = PendingIntent.getBroadcast(
      context, side.ordinal, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
    val at = rest?.nextChangeAt(now) ?: return alarms.cancel(pending)
    alarms.setExactOrLate(at, pending)
  }

  private fun notify(context: Context, side: Side, rest: Rest, now: Long, alert: Boolean) {
    val manager = NotificationManagerCompat.from(context)
    // Missing permission (Android 13+, not yet granted): the in-app rest bar still works.
    if (!manager.areNotificationsEnabled()) return
    val alerts = RestStore(context, side).alerts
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
    // or timer. That category also gets past Do Not Disturb, so it is used only while that is off, or
    // on for other apps only. Then also without an alert, or the time would leave the always-on display.
    val timer = Quiet.isAlone(context) ||
      alert && manager.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL
    val builder = NotificationCompat.Builder(context, alerts.channelId)
      .setSmallIcon(R.drawable.rest_timer_24)
      .setContentTitle(side.title(rest.phase(now)))
      .setContentText(rest.label.ifEmpty { null })
      .setContentIntent(open)
      .addAction(0, "Stop", press(context, side, STOP_ACTION))
      .addAction(0, "+1 min", press(context, side, MORE_ACTION))
      .setCategory(
        if (timer) NotificationCompat.CATEGORY_ALARM else NotificationCompat.CATEGORY_STOPWATCH
      )
      // The default, private, hides the time on a secure lock screen.
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setSilent(!alert)
      // Before channels (Android 7), the notification carries these three.
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setVibrate(if (alerts.vibration) alerts.pattern else null)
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
    if (!alert && isRinging(context, side)) manager.cancel(side.notificationId)
    try {
      manager.notify(side.notificationId, notification)
    } catch (_: SecurityException) {
      // Permission revoked between the check and the post. Same as not granted.
    }
  }

  private fun press(context: Context, side: Side, action: String) = PendingIntent.getBroadcast(
    context,
    side.ordinal,
    Intent(context, RestActionReceiver::class.java)
      .setAction(action)
      .putExtra(SIDE_EXTRA, side.id)
      .addFlags(Intent.FLAG_RECEIVER_FOREGROUND),
    PendingIntent.FLAG_IMMUTABLE
  )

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
    if (alerts.vibration && vibrated != false) channel.setVibrationPattern(alerts.pattern)
    // Without this line a channel gets the phone's notification sound.
    if (!alerts.sound) channel.setSound(null, null)
    manager.createNotificationChannel(channel.build())
    OLD_CHANNEL_IDS.forEach(manager::deleteNotificationChannel)
  }
}

private val Intent.side get() = Side.of(getStringExtra(SIDE_EXTRA))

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
  override fun onReceive(context: Context, intent: Intent) = RestAlerts.onAlarm(context, intent.side)
}

/** Runs when someone presses a button on the notification. */
class RestActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = when (intent.action) {
    STOP_ACTION -> RestAlerts.onPress(context, intent.side, stop = true)
    MORE_ACTION -> RestAlerts.onPress(context, intent.side, stop = false)
    else -> Unit
  }
}

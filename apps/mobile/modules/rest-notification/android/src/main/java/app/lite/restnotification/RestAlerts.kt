package app.lite.restnotification

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import java.lang.ref.WeakReference

/** Channels from before 1.0.0. The ones now are in [AlertSettings.channelId]. */
private val OLD_CHANNEL_IDS = listOf("rest_timer", "rest_timer_alerts")
private const val STOP_ACTION = "app.lite.rest.STOP"
private const val MORE_ACTION = "app.lite.rest.MORE"
/** On alarm and button intents: the [Side.id] they are for. */
private const val SIDE_EXTRA = "side"
/** Tells a running JS to read the change. In src/ui/rest-notification.android.ts too. */
private const val CHANGED_EVENT = "restNotificationChanged"

/**
 * Keeps each side's notification right without JS. An alarm starts [RestAlarmReceiver]
 * when the rest ends, also under Doze and after Android ended the process. The notification's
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
   * an alert that still rings, on the other side too. With `ended`, JS says instead that the
   * rest just ended in front. True when it's handled here, so JS plays nothing.
   */
  @Synchronized
  fun set(context: ReactContext, side: Side, rest: Rest?, ended: Boolean): Boolean {
    app = WeakReference(context)
    val store = RestStore(context, side)
    if (!ended) {
      silence(context, Side.entries - side)
      // Skip, more time or the next set. Not the app coming back, or a rest that ends just then
      // would hardly be felt.
      if (cutsBuzz(store.state.rest, rest)) Buzz.stop(context)
    }
    val missed = !ended && rest?.missedEnd(store.awaitedEnd, System.currentTimeMillis()) == true
    if (rest != null && (ended || missed)) {
      // JS is behind a press. The notification shows that already.
      if (keep(store, rest)) announce(context, side, rest, repeats = !missed)
    } else if (keep(store, rest)) update(context, side, rest, alert = false)
    return ended
  }

  /** False when a press that JS hasn't read yet wins over this rest. */
  private fun keep(store: RestStore, rest: Rest?): Boolean {
    val state = store.state.set(rest)
    if (state.rest != rest) return false
    store.state = state
    return true
  }

  /**
   * The rest ended. JS and the alarm both come here in front, and only the first one alerts. Someone
   * who just opened the app needs no alert that `repeats` until they do.
   */
  private fun announce(context: Context, side: Side, rest: Rest, repeats: Boolean = true) {
    val now = System.currentTimeMillis()
    // Still resting after the alarm means the phone's clock was set back.
    if (rest.phase(now) != Rest.Phase.OVER) return update(context, side, rest, alert = false)
    val inFront = app?.get()?.lifecycleState == LifecycleState.RESUMED
    val alerts = alerts(context).let { if (repeats) it else it.copy(keepRinging = false) }
    val announce = alerts.announce(inFront, posted[side]?.shows(rest, now) == true)
    if (announce == Announce.NOTHING) return
    // First, because it makes the channel.
    update(context, side, rest, announce == Announce.ALERT, alerts)
    if (alerts.buzzes(channelVibrates(context, alerts))) Buzz.play(context, *alerts.pattern)
  }

  private fun alerts(context: Context) = RestStore(context, Side.EVEN).alerts
    .forRinger(playsSounds = ringerMode(context) == AudioManager.RINGER_MODE_NORMAL)

  private fun ringerMode(context: Context) = context.getSystemService(AudioManager::class.java).ringerMode

  /** Ends the alerts that still ring on these sides. Their notifications stay. */
  private fun silence(context: Context, sides: Iterable<Side>) {
    for (side in sides)
      if (isRinging(context, side)) update(context, side, RestStore(context, side).state.rest, alert = false)
  }

  /** You logged a set. It may start no rest, and leave the other side's where it was. */
  @Synchronized
  fun endAlerts(context: Context) {
    Buzz.stop(context)
    silence(context, Side.entries)
  }

  /** Also ends an alert that rings by the settings before. */
  @Synchronized
  fun setAlerts(context: Context, alerts: AlertSettings) {
    RestStore(context, Side.EVEN).alerts = alerts
    // Only then, because this also runs when the app opens.
    if (!alerts.vibration) Buzz.stop(context)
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
    announce(context, side, RestStore(context, side).state.rest ?: return)
  }

  /** Asks Android, because the process that started it may be gone. */
  private fun isRinging(context: Context, side: Side) =
    context.getSystemService(NotificationManager::class.java).activeNotifications.any {
      it.id == side.notificationId && it.notification.flags and Notification.FLAG_INSISTENT != 0
    }

  /** Whether nothing on the phone mutes a channel that vibrates. Android doesn't tell when it's off for all apps. */
  private fun channelVibrates(context: Context, alerts: AlertSettings): Boolean {
    val manager = NotificationManagerCompat.from(context)
    if (!manager.areNotificationsEnabled()) return false
    if (ringerMode(context) == AudioManager.RINGER_MODE_SILENT) return false
    // Battery saver keeps only alarms and calls vibrating.
    if (context.getSystemService(PowerManager::class.java).isPowerSaveMode) return false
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

  /** Skip, Done or "+1 min" on the notification. */
  @Synchronized
  fun onPress(context: Context, side: Side, stop: Boolean) {
    Buzz.stop(context)
    val store = RestStore(context, side)
    store.state = store.state.press(stop, System.currentTimeMillis())
    update(context, side, store.state.rest, alert = false)
    app?.get()?.takeIf { it.hasActiveReactInstance() }?.emitDeviceEvent(CHANGED_EVENT)
  }

  private fun update(
    context: Context, side: Side, rest: Rest?, alert: Boolean, alerts: AlertSettings = alerts(context)
  ) {
    val now = System.currentTimeMillis()
    val live = rest?.takeIf { now < it.goneAt }
    schedule(context, side, live, now)
    if (live == null) posted.remove(side) else posted[side] = Posted(live, live.phase(now))
    if (live == null) NotificationManagerCompat.from(context).cancel(side.notificationId)
    else notify(context, side, live, now, alert, alerts)
  }

  /** One alarm at a time for each side, for the end of its rest. It replaces or cancels the one before. */
  private fun schedule(context: Context, side: Side, rest: Rest?, now: Long) {
    val alarms = context.getSystemService(AlarmManager::class.java)
    val intent = Intent(context, RestAlarmReceiver::class.java)
      .putExtra(SIDE_EXTRA, side.id)
      .addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
    // Extras don't tell two of these apart, the request code does.
    val pending = PendingIntent.getBroadcast(
      context, side.ordinal, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
    val end = rest?.takeIf { it.phase(now) == Rest.Phase.RESTING }?.endsAt
    if (end != null) alarms.setExactOrLate(end, pending) else alarms.cancel(pending)
    RestStore(context, side).awaitedEnd = end
  }

  private fun notify(
    context: Context, side: Side, rest: Rest, now: Long, alert: Boolean, alerts: AlertSettings
  ) {
    val manager = NotificationManagerCompat.from(context)
    // Missing permission (Android 13+, not yet granted): the in-app rest bar still works.
    if (!manager.areNotificationsEnabled()) return
    createChannel(manager, alerts)
    val open = PendingIntent.getActivity(
      context,
      0,
      Intent(Intent.ACTION_VIEW, Uri.parse("lite://workout")).setPackage(context.packageName),
      PendingIntent.FLAG_IMMUTABLE
    )
    val clock = rest.clock(now)
    // Android 15+ plays an app's second alert within a minute at 30% strength, unless it is an alarm
    // or timer. That category also gets past Do Not Disturb, so it is used only while that is off, or
    // on for other apps only. Then also without an alert, or the time would leave the always-on display.
    val timer = Quiet.isAlone(context) ||
      alert && manager.currentInterruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALL
    val phase = rest.phase(now)
    val builder = NotificationCompat.Builder(context, alerts.channelId)
      .setSmallIcon(R.drawable.rest_timer_24)
      .setContentTitle(side.title(phase))
      .setContentText(rest.label.ifEmpty { null })
      .setContentIntent(open)
      // The same words as in the app.
      .addAction(0, if (phase == Rest.Phase.OVER) "Done" else "Skip", press(context, side, STOP_ACTION))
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
      .setVibrate(if (alerts.vibration && alerts.keepRinging) alerts.pattern else null)
      .setSound(if (alerts.sound) Settings.System.DEFAULT_NOTIFICATION_URI else null)
      .setShowWhen(true)
      .setWhen(clock.at)
      .setUsesChronometer(true)
      .setChronometerCountDown(clock.down)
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
    val made = manager.getNotificationChannelCompat(alerts.channelId)
    if (made != null) {
      // Only the name can still change. This one was called "Rest timer, silent".
      if (made.name != alerts.channelName)
        manager.createNotificationChannel(made.toBuilder().setName(alerts.channelName).build())
      return
    }
    // Someone who silenced or blocked the rest timer before keeps that choice.
    val lowered = (OLD_CHANNEL_IDS + alerts.vibratingChannelId)
      .mapNotNull { manager.getNotificationChannelCompat(it)?.importance }
      .filter { it < NotificationManagerCompat.IMPORTANCE_DEFAULT }
      .minOrNull()
    val channel = NotificationChannelCompat
      .Builder(alerts.channelId, lowered ?: NotificationManagerCompat.IMPORTANCE_HIGH)
      .setName(alerts.channelName)
    // Someone may have turned off only the vibration of the one before.
    val vibrated = manager.getNotificationChannelCompat(OLD_CHANNEL_IDS.last())?.shouldVibrate()
    if (alerts.vibration && alerts.keepRinging && vibrated != false) channel.setVibrationPattern(alerts.pattern)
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

/** Runs when a rest ends. */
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

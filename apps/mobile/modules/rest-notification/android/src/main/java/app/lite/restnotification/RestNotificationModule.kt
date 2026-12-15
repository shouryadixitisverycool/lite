package app.lite.restnotification

import android.app.PendingIntent
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import io.github.expo.modules.v2.react.androidContext

private const val CHANNEL_ID = "rest_timer"
private const val NOTIFICATION_ID = 1

/**
 * The rest timer on the lock screen (docs/UI.md, "Rest timer"). The system chronometer draws the
 * countdown, so nothing in the app ticks while it's in the background. JS calls `show` again at
 * each phase change. On Android 16 the notification asks to be promoted to a Live Update.
 */
@ExpoModule("RestNotification")
class RestNotificationModule : Module() {
  /**
   * Posts or replaces the notification. With `countDown` the chronometer counts down to `whenMs`
   * (epoch ms), otherwise it counts up from it. `timeoutMs` > 0 removes it after that long, so a
   * notification left behind by a killed app doesn't stay forever.
   */
  @JS
  fun show(title: String, whenMs: Double, countDown: Boolean, timeoutMs: Double) {
    val context = androidContext
    val manager = NotificationManagerCompat.from(context)
    // Missing permission (Android 13+, not yet granted): the in-app rest bar still works.
    if (!manager.areNotificationsEnabled()) return
    manager.createNotificationChannel(
      NotificationChannelCompat.Builder(CHANNEL_ID, NotificationManagerCompat.IMPORTANCE_DEFAULT)
        .setName("Rest timer")
        .setVibrationEnabled(false)
        .setSound(null, null)
        .build()
    )
    val open = context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
      PendingIntent.getActivity(context, 0, it, PendingIntent.FLAG_IMMUTABLE)
    }
    val builder = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.drawable.rest_timer_24)
      .setContentTitle(title)
      .setContentIntent(open)
      .setCategory(NotificationCompat.CATEGORY_STOPWATCH)
      // The default, private, hides the countdown on a secure lock screen.
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setSilent(true)
      .setOnlyAlertOnce(true)
      .setShowWhen(true)
      .setWhen(whenMs.toLong())
      .setUsesChronometer(true)
      .setChronometerCountDown(countDown)
      .setRequestPromotedOngoing(true)
    if (timeoutMs > 0) builder.setTimeoutAfter(timeoutMs.toLong())
    try {
      manager.notify(NOTIFICATION_ID, builder.build())
    } catch (_: SecurityException) {
      // Permission revoked between the check and the post. Same as not granted.
    }
  }

  @JS
  fun hide() {
    NotificationManagerCompat.from(androidContext).cancel(NOTIFICATION_ID)
  }
}

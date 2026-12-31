package app.lite.restnotification

import android.app.AlarmManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import io.github.expo.modules.v2.react.reactContext

/** The rest timer on the lock screen (docs/UI.md, "Rest timer"). See [RestAlerts]. */
@ExpoModule("RestNotification")
class RestNotificationModule : Module() {
  /**
   * Shows this rest and sets its alarms, in place of the rest this side had before. Times are epoch ms:
   * ready at `endsAt`, over at `overAt`, and off the lock screen [STALE_MS] later. `label` names the set.
   * `began` says a phase just began with the app in front. True when it's handled here, so JS plays nothing.
   * `side` is "left", "right" or "" for an even set. Only a rest that's `upNext` alerts when it's over.
   */
  @JS
  fun show(
    startedAt: Double,
    endsAt: Double,
    overAt: Double,
    countUp: Boolean,
    label: String,
    began: Boolean,
    side: String,
    upNext: Boolean
  ): Boolean = RestAlerts.set(
    reactContext,
    Side.of(side),
    Rest.of(startedAt.toLong(), endsAt.toLong(), overAt.toLong(), countUp, label, upNext),
    began
  )

  @JS
  fun hide(side: String) {
    RestAlerts.set(reactContext, Side.of(side), null, began = false)
  }

  /** How the next alert sounds and feels. Kept for when the app isn't running. */
  @JS
  fun setAlerts(sound: Boolean, vibration: Boolean, longVibration: Boolean, keepRinging: Boolean) =
    RestAlerts.setAlerts(reactContext, AlertSettings(sound, vibration, longVibration, keepRinging))

  /** Android 12 and 12L let the user turn exact alarms off. Then alerts can come late. */
  @JS
  fun exactAlarmsOff(): Boolean = !reactContext.getSystemService(AlarmManager::class.java).exactAllowed()

  /** Opens the system screen that turns them on. */
  @JS
  fun openExactAlarmSettings() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
    open(
      Intent(
        Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
        Uri.parse("package:${reactContext.packageName}")
      )
    )
  }

  /** Vibrates at `at` (epoch ms) if the app isn't in front then. See [StartAlarm]. */
  @JS
  fun setStartAlarm(at: Double) = StartAlarm.set(reactContext, at.toLong())

  @JS
  fun cancelStartAlarm() = StartAlarm.set(reactContext, null)

  /** Turns lite's own Do Not Disturb on or off. See [Quiet]. */
  @JS
  fun setQuiet(on: Boolean) = Quiet.set(reactContext, on)

  @JS
  fun quietSupported(): Boolean = Quiet.supported

  /** The user allowed lite to use Do Not Disturb, in Android's settings. */
  @JS
  fun quietAllowed(): Boolean = Quiet.allowed(reactContext)

  /** Opens Android's list of apps that may use Do Not Disturb. */
  @JS
  fun openQuietSettings() = open(Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS))

  private fun open(intent: Intent) {
    try {
      reactContext.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (_: ActivityNotFoundException) {
      // Some phones leave a screen out. Alerts still come, maybe late, and Zen works without the quiet.
    }
  }

  /** What the buttons on this side's notification did that JS hasn't acknowledged, as JSON, or "". */
  @JS
  fun pendingChange(side: String): String = RestAlerts.changeJson(reactContext, Side.of(side))

  /** JS saved this change, so it can go. */
  @JS
  fun acknowledge(side: String, change: String) = RestAlerts.acknowledge(reactContext, Side.of(side), change)
}

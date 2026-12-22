package app.lite.restnotification

import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import io.github.expo.modules.v2.react.reactContext

/** The rest timer on the lock screen (docs/UI.md, "Rest timer"). See [RestAlerts]. */
@ExpoModule("RestNotification")
class RestNotificationModule : Module() {
  /**
   * Shows this rest and sets its alarms, in place of the rest before it. Times are epoch ms:
   * ready at `endsAt`, over at `overAt`, and off the lock screen at `goneAt`. `label` names the set.
   */
  @JS
  fun show(startedAt: Double, endsAt: Double, overAt: Double, goneAt: Double, countUp: Boolean, label: String) =
    RestAlerts.set(
      reactContext,
      Rest(startedAt.toLong(), endsAt.toLong(), overAt.toLong(), goneAt.toLong(), countUp, label)
    )

  @JS
  fun hide() = RestAlerts.set(reactContext, null)

  /** Vibrates at `at` (epoch ms) if the app isn't in front then. See [StartAlarm]. */
  @JS
  fun setStartAlarm(at: Double) = StartAlarm.set(reactContext, at.toLong())

  @JS
  fun cancelStartAlarm() = StartAlarm.set(reactContext, null)

  /** What the notification's buttons did that JS hasn't acknowledged, as JSON, or "". */
  @JS
  fun pendingChange(): String = RestAlerts.changeJson(reactContext)

  /** JS saved this change, so it can go. */
  @JS
  fun acknowledge(change: String) = RestAlerts.acknowledge(reactContext, change)
}

package app.lite.pushnotifications

import android.content.Intent
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import io.github.expo.modules.v2.react.androidContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Friend alerts through Firebase Cloud Messaging. See docs/push-notifications.md. */
@ExpoModule("PushNotifications")
class PushNotificationsModule : Module() {
  /** False when the user refused the permission or turned lite's notifications off. */
  @JS
  fun isAllowed(): Boolean = NotificationManagerCompat.from(androidContext).areNotificationsEnabled()

  /** Returns this phone's token in the given Firebase project. Throws when Google can't be reached. */
  @JS
  suspend fun register(
    projectId: String,
    appId: String,
    apiKey: String,
    senderId: String,
    deviceId: String
  ): String = withContext(Dispatchers.IO) {
    PushAlerts.createChannels(androidContext)
    FirebaseSetup.register(androidContext, FirebaseConfig(projectId, appId, apiKey, senderId), deviceId)
  }

  /** Ends push for this session. Works offline; the token goes too when Google can be reached. */
  @JS
  suspend fun unregister(deviceId: String): Unit = withContext(Dispatchers.IO) {
    // Now, not after a running registration: alerts stop at once.
    PushState(androidContext).forget(deviceId)
    PushAlerts.clear(androidContext, null)
    FirebaseSetup.unregister(androidContext, deviceId)
  }

  /** `unregister` for whichever session is saved here, when JS no longer knows its ID. */
  @JS
  suspend fun unregisterSaved(): Unit {
    PushState(androidContext).deviceId?.let { unregister(it) }
  }

  /** Friends' names by user ID, as a JSON object, for alerts that arrive while the app is closed. */
  @JS
  fun setFriends(json: String) {
    PushState(androidContext).friendsJson = json
  }

  /** The alerts about you, which the notification list has too. */
  @JS
  fun clearListed(): Unit = PushAlerts.clearListed(androidContext)

  /** While the notification list is in front, new alerts about you stay quiet. */
  @JS
  fun setListVisible(visible: Boolean) {
    PushAlerts.listVisible = visible
  }

  /** The workout on screen, or "" for none. Its alerts are cleared and new ones stay quiet. */
  @JS
  fun setVisibleWorkout(id: String) {
    PushAlerts.visibleWorkout = id.lowercase().ifEmpty { null }
    if (id.isNotEmpty()) PushAlerts.clear(androidContext, id.lowercase())
  }

  /** Android's notification settings for lite, for when it won't show the permission dialog again. */
  @JS
  fun openSettings() {
    androidContext.startActivity(
      Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
        .putExtra(Settings.EXTRA_APP_PACKAGE, androidContext.packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    )
  }
}

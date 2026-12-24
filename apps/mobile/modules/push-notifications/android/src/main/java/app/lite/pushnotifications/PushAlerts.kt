package app.lite.pushnotifications

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.annotation.StringRes
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.util.UUID

private const val NOTIFICATION_ID = 2 // 1 is the rest timer

/**
 * The alerts lite knows. `id` is the server's name for the category and the Android channel ID, so
 * never rename one. A new one needs an entry here, its strings, and a rule on the server
 * (docs/push-notifications.md).
 */
private enum class Kind(
  val id: String,
  @StringRes val text: Int,
  @StringRes val channel: Int,
  /** The screen a tap opens, before the workout ID. */
  val path: String
) {
  STARTED("friendStarted", R.string.push_friend_started, R.string.push_channel_started, "friend-workout"),
  FINISHED("friendFinished", R.string.push_friend_finished, R.string.push_channel_finished, "friend-workout"),
  PR("friendPr", R.string.push_friend_pr, R.string.push_channel_pr, "friend-workout"),
  REACTION("reaction", R.string.push_reaction, R.string.push_channel_reaction, "history"),
  COMMENT("comment", R.string.push_comment, R.string.push_channel_comment, "history")
}

internal object PushAlerts {
  /** The workout on screen, set by JS. Null in a process that has no UI. */
  @Volatile
  var visibleWorkout: String? = null

  fun createChannels(context: Context) {
    NotificationManagerCompat.from(context).createNotificationChannelsCompat(
      Kind.entries.map {
        NotificationChannelCompat.Builder(it.id, NotificationManagerCompat.IMPORTANCE_DEFAULT)
          .setName(context.getString(it.channel))
          .build()
      }
    )
  }

  /** Turns a message into a notification. The message has only IDs, so the name comes from PushState. */
  fun show(context: Context, data: Map<String, String>, sentAt: Long) {
    val state = PushState(context)
    val deviceId = state.deviceId
    // For a session this phone no longer has.
    if (deviceId == null || data["d"] != deviceId) return
    // A newer server may send kinds this build doesn't know.
    val kind = Kind.entries.firstOrNull { it.id == data["k"] } ?: return
    val workout = try {
      UUID.fromString(data["w"] ?: return).toString()
    } catch (_: IllegalArgumentException) {
      return
    }
    if (workout == visibleWorkout) return
    val manager = NotificationManagerCompat.from(context)
    if (!manager.areNotificationsEnabled()) return
    createChannels(context)

    // One slot per friend's workout, so "finished" replaces "started". Reactions get one per friend, and so do
    // comments, apart from the reactions.
    val tag = when (kind) {
      Kind.REACTION -> "$workout/${data["a"]}"
      Kind.COMMENT -> "$workout/${data["a"]}/comment"
      else -> workout
    }
    // Google can deliver out of order: a late "started" must not replace "finished".
    val newer = context.getSystemService(NotificationManager::class.java)?.activeNotifications
      ?.any { it.id == NOTIFICATION_ID && it.tag == tag && it.notification.`when` > sentAt }
    if (sentAt > 0 && newer == true) return

    val name = state.friendName(data["a"]) ?: context.getString(R.string.push_someone)
    val text = if (kind == Kind.FINISHED && data["pr"] == "1") R.string.push_friend_finished_pr else kind.text
    // expo-router opens the link, whether or not the app is running.
    val open = Intent(Intent.ACTION_VIEW, Uri.parse("lite://${kind.path}/$workout"))
      .setPackage(context.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    val notification = NotificationCompat.Builder(context, kind.id)
      .setSmallIcon(R.drawable.push_24)
      .setContentTitle(context.getString(text, name))
      .setCategory(NotificationCompat.CATEGORY_SOCIAL)
      .setAutoCancel(true)
      // More comments from the same friend update the alert without another buzz.
      .setOnlyAlertOnce(kind == Kind.COMMENT)
      .setShowWhen(true)
      .setWhen(if (sentAt > 0) sentAt else System.currentTimeMillis())
      .setContentIntent(
        PendingIntent.getActivity(context, 0, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      )
      .build()
    try {
      manager.notify(tag, NOTIFICATION_ID, notification)
    } catch (_: SecurityException) {
      // Permission revoked between the check and the post.
    }
  }

  /** Clears alerts about one workout, or all of them when `workout` is null. */
  fun clear(context: Context, workout: String?) {
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    for (n in manager.activeNotifications) {
      val tag = n.tag ?: continue
      if (n.id == NOTIFICATION_ID && (workout == null || tag.startsWith(workout))) manager.cancel(tag, n.id)
    }
  }
}

/**
 * Receives messages, also in a process Android started for one. A new token needs no handling: the
 * app compares its token with the server's on every launch and return to the foreground.
 */
class PushMessagingService : FirebaseMessagingService() {
  override fun onMessageReceived(message: RemoteMessage) =
    PushAlerts.show(this, message.data, message.sentTime)
}

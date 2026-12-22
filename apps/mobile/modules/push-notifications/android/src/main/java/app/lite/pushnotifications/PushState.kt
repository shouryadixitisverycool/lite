package app.lite.pushnotifications

import android.content.Context
import org.json.JSONException
import org.json.JSONObject

/** What a phone registers with: the public half of the server owner's Firebase project. */
internal data class FirebaseConfig(
  val projectId: String,
  val appId: String,
  val apiKey: String,
  val senderId: String
)

/**
 * What a push needs before any JavaScript runs, because Android can start the process just to
 * deliver one. JS keeps it current. Reading lite.db here instead would open the file with
 * Android's SQLite next to expo-sqlite's own copy, and two SQLite libraries in one process can
 * corrupt a database.
 */
internal class PushState(context: Context) {
  private val prefs = context.getSharedPreferences("lite_push", Context.MODE_PRIVATE)

  var firebase: FirebaseConfig?
    get() {
      return FirebaseConfig(
        projectId = prefs.getString("projectId", null) ?: return null,
        appId = prefs.getString("appId", null) ?: return null,
        apiKey = prefs.getString("apiKey", null) ?: return null,
        senderId = prefs.getString("senderId", null) ?: return null
      )
    }
    set(value) = prefs.edit()
      .putString("projectId", value?.projectId)
      .putString("appId", value?.appId)
      .putString("apiKey", value?.apiKey)
      .putString("senderId", value?.senderId)
      .apply()

  /** The signed-in session's device ID on the server, or null when signed out. */
  var deviceId: String?
    get() = prefs.getString("deviceId", null)
    set(value) = prefs.edit().putString("deviceId", value).apply()

  /** Signs `id` out. Another session may have registered since, and that one stays. */
  fun forget(id: String) {
    if (deviceId == id) deviceId = null
  }

  /** Friends' names by user ID, as a JSON object. */
  var friendsJson: String?
    get() = prefs.getString("friends", null)
    set(value) = prefs.edit().putString("friends", value).apply()

  fun friendName(userId: String?): String? {
    if (userId == null) return null
    return try {
      JSONObject(friendsJson ?: return null).optString(userId).trim().ifEmpty { null }
    } catch (_: JSONException) {
      null
    }
  }
}

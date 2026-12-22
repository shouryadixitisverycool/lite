package app.lite.pushnotifications

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.util.Log
import com.google.android.gms.tasks.Tasks
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import java.util.concurrent.TimeUnit

internal const val TAG = "LitePush"
private const val TIMEOUT_S = 30L

/**
 * Starts Firebase with the config of the user's own server. Android apps usually bake one project
 * in with google-services.json, but one lite APK has to work with every self-hosted server.
 */
internal object FirebaseSetup {
  /** Starts Firebase from the saved config, if there is one. */
  fun start(context: Context) {
    val config = PushState(context).firebase ?: return
    if (running(context) != null) return
    FirebaseApp.initializeApp(
      context,
      FirebaseOptions.Builder()
        .setProjectId(config.projectId)
        .setApplicationId(config.appId)
        .setApiKey(config.apiKey)
        .setGcmSenderId(config.senderId)
        .build()
    )
  }

  /**
   * Returns a token for `config` and `deviceId`. A token from another Firebase project or another
   * session is dropped first, so its server can't reach this phone. Blocks on the network.
   */
  @Synchronized
  fun register(context: Context, config: FirebaseConfig, deviceId: String): String {
    val state = PushState(context)
    val otherProject = state.firebase != null && state.firebase != config
    if (otherProject || state.deviceId != deviceId) dropToken(context)
    if (otherProject) running(context)?.delete()
    state.firebase = config
    state.deviceId = deviceId
    start(context)
    return Tasks.await(FirebaseMessaging.getInstance().token, TIMEOUT_S, TimeUnit.SECONDS)
  }

  /**
   * Drops the session and its token. The lock makes it wait for a running `register`, which may
   * have written the session back.
   */
  @Synchronized
  fun unregister(context: Context, deviceId: String) {
    val state = PushState(context)
    state.forget(deviceId)
    if (state.deviceId == null) dropToken(context)
  }

  /** Offline this fails and that's fine: PushAlerts ignores messages for any other device ID. */
  private fun dropToken(context: Context) {
    if (running(context) == null) return
    try {
      Tasks.await(FirebaseMessaging.getInstance().deleteToken(), TIMEOUT_S, TimeUnit.SECONDS)
    } catch (e: Exception) {
      Log.w(TAG, "Couldn't delete the push token", e)
    }
  }

  private fun running(context: Context): FirebaseApp? =
    FirebaseApp.getApps(context).firstOrNull { it.name == FirebaseApp.DEFAULT_APP_NAME }
}

/**
 * Android creates providers before anything else in the process, so Firebase is ready even when a
 * push is what started the app and no JavaScript has run.
 */
class FirebaseStartProvider : ContentProvider() {
  override fun onCreate(): Boolean {
    try {
      context?.let(FirebaseSetup::start)
    } catch (e: Exception) {
      Log.e(TAG, "Couldn't start Firebase", e) // the app must open without push
    }
    return false
  }

  override fun query(uri: Uri, p: Array<String>?, s: String?, a: Array<String>?, o: String?) = null
  override fun getType(uri: Uri): String? = null
  override fun insert(uri: Uri, values: ContentValues?): Uri? = null
  override fun delete(uri: Uri, s: String?, a: Array<String>?) = 0
  override fun update(uri: Uri, values: ContentValues?, s: String?, a: Array<String>?) = 0
}

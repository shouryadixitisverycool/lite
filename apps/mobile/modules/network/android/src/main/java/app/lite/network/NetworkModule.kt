package app.lite.network

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import androidx.core.os.bundleOf
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.InetAddress
import java.net.UnknownHostException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Whether the phone has a network, and whether a host name leads anywhere.
 *
 * A network counts without internet behind it, because a lite server at home still answers on
 * the same Wi-Fi. The older module API, because the one the other modules use has no documented events.
 */
class NetworkModule : Module() {
  private val manager: ConnectivityManager
    get() {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      return context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    }

  private var callback: ConnectivityManager.NetworkCallback? = null

  override fun definition() = ModuleDefinition {
    Name("LiteNetwork")

    Events("onChange")

    Function("isConnected") { manager.activeNetwork != null }

    // Not on the modules' own thread: a lookup without an answer takes many seconds.
    AsyncFunction("resolves") Coroutine { host: String ->
      withContext(Dispatchers.IO) {
        try {
          InetAddress.getByName(host)
          true
        } catch (_: UnknownHostException) {
          false
        }
      }
    }

    OnStartObserving("onChange") { watch() }

    OnStopObserving("onChange") { unwatch() }

    OnDestroy { unwatch() }
  }

  private fun watch() {
    if (callback != null) return
    val watcher = object : ConnectivityManager.NetworkCallback() {
      // Also when the phone moves from one network to another, without a loss in between.
      override fun onAvailable(network: Network) = tell(true)

      override fun onLost(network: Network) = tell(false)

      // Android can keep the network from this app alone, like while it saves data.
      override fun onBlockedStatusChanged(network: Network, blocked: Boolean) = tell(!blocked)
    }
    manager.registerDefaultNetworkCallback(watcher)
    callback = watcher
  }

  private fun unwatch() {
    callback?.let { manager.unregisterNetworkCallback(it) }
    callback = null
  }

  private fun tell(connected: Boolean) = sendEvent("onChange", bundleOf("connected" to connected))
}

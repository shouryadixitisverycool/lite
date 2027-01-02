package app.lite.network

import android.content.Context
import android.net.ConnectivityManager
import android.net.DnsResolver
import android.net.Network
import android.os.Build
import androidx.core.os.bundleOf
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.InetAddress
import java.net.UnknownHostException
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

/** The DNS answer "no such name". */
private const val NXDOMAIN = 3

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

  /** What the app heard last. Android reports one network several times, and only a change is news. */
  private var told: Pair<Network?, Boolean?>? = null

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
          // Also thrown when no DNS server answers, which says nothing about the name.
          if (isUnknownName(host)) false else null
        }
      }
    }

    OnStartObserving("onChange") { watch() }

    OnStopObserving("onChange") { unwatch() }

    OnDestroy { unwatch() }
  }

  private fun watch() {
    if (callback != null) return
    // The app asks isConnected itself when it starts to listen.
    told = manager.activeNetwork.let { it to (it != null) }
    val watcher = object : ConnectivityManager.NetworkCallback() {
      // Also when the phone moves from one network to another, without a loss in between.
      override fun onAvailable(network: Network) = tell(network, true)

      override fun onLost(network: Network) = tell(null, false)

      // Android can keep a network from this app alone, like while it saves data or a VPN that
      // must be on is off. The phone is connected then, so this isn't "no network".
      override fun onBlockedStatusChanged(network: Network, blocked: Boolean) =
        tell(network, if (blocked) null else true)
    }
    manager.registerDefaultNetworkCallback(watcher)
    callback = watcher
  }

  private fun unwatch() {
    callback?.let { manager.unregisterNetworkCallback(it) }
    callback = null
  }

  /** Whether DNS answers that nobody has this name. Before Android 10 there's no way to ask. */
  private suspend fun isUnknownName(host: String): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false
    return suspendCancellableCoroutine { done ->
      DnsResolver.getInstance().query(
        null,
        host,
        DnsResolver.FLAG_EMPTY,
        Dispatchers.IO.asExecutor(),
        null,
        object : DnsResolver.Callback<List<InetAddress>> {
          override fun onAnswer(answer: List<InetAddress>, rcode: Int) =
            done.resume(rcode == NXDOMAIN)

          override fun onError(error: DnsResolver.DnsException) = done.resume(false)
        },
      )
    }
  }

  private fun tell(network: Network?, connected: Boolean?) {
    val now = network to connected
    if (now == told) return
    told = now
    sendEvent("onChange", bundleOf("connected" to connected))
  }
}

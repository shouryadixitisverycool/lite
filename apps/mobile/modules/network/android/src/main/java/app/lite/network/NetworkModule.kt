package app.lite.network

import android.content.Context
import android.net.ConnectivityManager
import android.net.DnsResolver
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.CancellationSignal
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

  private var watcher: Watcher? = null

  override fun definition() = ModuleDefinition {
    Name("LiteNetwork")

    Events("onChange")

    Function("isConnected") {
      // Expo starts observing a moment after the app asks. What the app hears here has to be
      // what the watcher compares with, or a change in between is lost.
      watch().connected
    }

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

    OnStartObserving("onChange") {
      watch()
      Unit
    }

    OnStopObserving("onChange") { unwatch() }

    OnDestroy { unwatch() }
  }

  @Synchronized
  private fun watch(): Watcher = watcher
    ?: Watcher(manager) { sendEvent("onChange", bundleOf("connected" to it)) }.also {
      it.start()
      watcher = it
    }

  @Synchronized
  private fun unwatch() {
    watcher?.stop()
    watcher = null
  }

  /** Whether DNS answers that nobody has this name. Before Android 10 there's no way to ask. */
  private suspend fun isUnknownName(host: String): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false
    return suspendCancellableCoroutine { done ->
      val stop = CancellationSignal()
      done.invokeOnCancellation { stop.cancel() }
      DnsResolver.getInstance().query(
        null,
        host,
        DnsResolver.FLAG_EMPTY,
        Dispatchers.IO.asExecutor(),
        stop,
        object : DnsResolver.Callback<List<InetAddress>> {
          override fun onAnswer(answer: List<InetAddress>, rcode: Int) =
            done.resume(rcode == NXDOMAIN)

          override fun onError(error: DnsResolver.DnsException) = done.resume(false)
        },
      )
    }
  }
}

/** What the phone is connected through. `connected` is null when that's unknown. */
private data class Link(val network: Network?, val carriers: List<Int>, val connected: Boolean?)

private val CARRIERS = listOf(
  NetworkCapabilities.TRANSPORT_WIFI,
  NetworkCapabilities.TRANSPORT_CELLULAR,
  NetworkCapabilities.TRANSPORT_ETHERNET,
  NetworkCapabilities.TRANSPORT_BLUETOOTH,
)

private fun ConnectivityManager.look(
  network: Network?,
  capabilities: NetworkCapabilities? = network?.let { getNetworkCapabilities(it) },
): Link {
  val carriers = CARRIERS.filter { capabilities?.hasTransport(it) == true }
  val onlyVpn =
    carriers.isEmpty() && capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
  return Link(network, carriers, if (onlyVpn) hasCarrier() else network != null)
}

/** A VPN stays on in airplane mode, with nothing under it. Some never say what they run on, so this looks for it. */
@Suppress("DEPRECATION")
private fun ConnectivityManager.hasCarrier() = allNetworks.any {
  val capabilities = getNetworkCapabilities(it)
  capabilities != null &&
    capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
    !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
}

/** Says when the phone gets a network, loses it or moves to another. Android calls this on a thread of its own. */
private class Watcher(
  private val manager: ConnectivityManager,
  private val onChange: (Boolean?) -> Unit,
) : ConnectivityManager.NetworkCallback() {
  /** What the app heard last. Android reports one network many times, and only a change is news. */
  private var link = manager.look(manager.activeNetwork)
  private var blocked = false

  val connected: Boolean?
    @Synchronized get() = link.connected

  fun start() = manager.registerDefaultNetworkCallback(this)

  // Android throws when it has already let go of it.
  fun stop() {
    runCatching { manager.unregisterNetworkCallback(this) }
  }

  // Since Android 8 the capabilities always follow. They also change when Wi-Fi under a VPN does.
  override fun onAvailable(network: Network) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) tell(manager.look(network))
  }

  override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) =
    tell(manager.look(network, capabilities))

  override fun onLost(network: Network) = tell(Link(null, emptyList(), false))

  // Android can keep a network from this app alone, like while it saves data or a VPN that
  // must be on is off. The phone is connected then, so this isn't "no network".
  override fun onBlockedStatusChanged(network: Network, blocked: Boolean) {
    synchronized(this) { this.blocked = blocked }
    tell(manager.look(network))
  }

  private fun tell(now: Link) {
    val next = synchronized(this) {
      // The block belongs to the network it was told about.
      if (now.network != link.network && now.connected == false) blocked = false
      val next = if (blocked && now.connected == true) now.copy(connected = null) else now
      if (next == link) return
      link = next
      next
    }
    onChange(next.connected)
  }
}

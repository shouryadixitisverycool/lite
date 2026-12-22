package app.lite.restnotification

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.os.Vibrator
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import java.lang.ref.WeakReference

/**
 * Vibrates once when a timed set's countdown ends while the app isn't in front, because Android
 * pauses JS timers there. In front, JS vibrates.
 */
internal object StartAlarm {
  /** Null in a process Android started for the alarm. */
  private var app: WeakReference<ReactContext>? = null

  /** Replaces the alarm before it. `at` is epoch ms, null cancels. */
  fun set(context: ReactContext, at: Long?) {
    app = WeakReference(context)
    val alarms = context.getSystemService(AlarmManager::class.java)
    val pending = PendingIntent.getBroadcast(
      context,
      0,
      Intent(context, StartAlarmReceiver::class.java).addFlags(Intent.FLAG_RECEIVER_FOREGROUND),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
    if (at == null) alarms.cancel(pending) else alarms.setExactOrLate(at, pending)
  }

  fun onAlarm(context: Context) {
    if (app?.get()?.lifecycleState == LifecycleState.RESUMED) return
    // Android drops other vibrations from the background, so it counts as an alarm.
    val alarm = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build()
    // As long as Haptic.start. The replacement for this call needs Android 8.
    @Suppress("DEPRECATION")
    context.getSystemService(Vibrator::class.java).vibrate(300, alarm)
  }
}

class StartAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = StartAlarm.onAlarm(context)
}

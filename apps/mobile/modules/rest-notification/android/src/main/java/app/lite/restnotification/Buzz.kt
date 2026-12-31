package app.lite.restnotification

import android.content.Context
import android.media.AudioAttributes
import android.os.SystemClock
import android.os.Vibrator

/**
 * Vibrates the phone itself, as Flex (MIT, github.com/brandonp2412/Flex) does at the end of its
 * timer. A notification's vibration depends on the phone's notification settings and is off in
 * battery saver, and a touch haptic is too weak to feel with the phone on a bench. It counts as an
 * alarm, because Android drops other vibrations from the background.
 */
internal object Buzz {
  /** When the last one ends, in ms since the phone started. */
  private var until = 0L

  /** `pattern` is off and on in turn, in ms. It plays once. */
  fun play(context: Context, vararg pattern: Long) {
    until = SystemClock.elapsedRealtime() + pattern.sum()
    val alarm = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build()
    // The replacement for this call needs Android 8.
    @Suppress("DEPRECATION")
    vibrator(context).vibrate(pattern, -1, alarm)
  }

  /** Only while one plays, because this also cuts off the haptic of the tap that ends it. */
  fun stop(context: Context) {
    if (SystemClock.elapsedRealtime() < until) vibrator(context).cancel()
    until = 0
  }

  @Suppress("DEPRECATION")
  private fun vibrator(context: Context) = context.getSystemService(Vibrator::class.java)
}

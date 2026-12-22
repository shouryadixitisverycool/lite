package app.lite.hapticpatterns

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.VibrationEffect.Composition
import android.os.Vibrator
import android.provider.Settings
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import io.github.expo.modules.v2.react.androidContext

/** One primitive: which, how strong (0 to 1), and the pause before it in ms. */
private data class Hit(val primitive: Int, val scale: Float, val delayMs: Int = 0)

/**
 * The app's touch vocabulary (src/ui/haptic.d.ts), composed from the vibrator's own primitives so
 * a landing thuds and a throw rises. `play` answers false when this phone can't do the pattern,
 * and JS plays a stock system effect instead.
 */
@ExpoModule("HapticPatterns")
class HapticPatternsModule : Module() {
  @JS
  fun play(name: String, amount: Double): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false
    val context = androidContext
    // The user turned touch feedback off. Say it played, so nothing else buzzes either.
    @Suppress("DEPRECATION")
    val enabled = Settings.System.getInt(
      context.contentResolver, Settings.System.HAPTIC_FEEDBACK_ENABLED, 1
    )
    if (enabled == 0) return true
    @Suppress("DEPRECATION")
    val vibrator = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return false
    val hits = pattern(name, amount.toFloat().coerceIn(0f, 1f)) ?: return false
    val used = hits.map { it.primitive }.distinct().toIntArray()
    if (!vibrator.areAllPrimitivesSupported(*used)) return false
    val composition = VibrationEffect.startComposition()
    for (hit in hits) composition.addPrimitive(hit.primitive, hit.scale, hit.delayMs)
    vibrator.vibrate(composition.compose())
    return true
  }

  // Only the primitives from Android 11. THUD and SPIN need 12 and few phones have them.
  private fun pattern(name: String, amount: Float): List<Hit>? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
    val click = Composition.PRIMITIVE_CLICK
    val tick = Composition.PRIMITIVE_TICK
    val rise = Composition.PRIMITIVE_QUICK_RISE
    val slowRise = Composition.PRIMITIVE_SLOW_RISE
    val fall = Composition.PRIMITIVE_QUICK_FALL
    return when (name) {
      "confirm" -> listOf(Hit(tick, 0.5f), Hit(click, 0.7f, 60))
      "success" -> listOf(
        Hit(click, 1f), Hit(click, 1f, 90), Hit(slowRise, 0.8f, 60), Hit(click, 1f, 20)
      )
      "phase" -> listOf(Hit(fall, 0.6f), Hit(fall, 0.6f, 160))
      "lift" -> listOf(Hit(rise, 0.35f))
      "land" -> listOf(Hit(fall, 0.5f), Hit(click, 1f), Hit(tick, 0.4f, 70))
      "toss" -> listOf(Hit(rise, 0.9f), Hit(click, 0.8f))
      "zoomIn" -> listOf(Hit(rise, 0.3f), Hit(tick, 0.8f))
      "zoomOut" -> listOf(Hit(tick, 0.8f), Hit(fall, 0.4f))
      "wall" -> listOf(Hit(click, 0.9f), Hit(click, 0.4f, 30))
      "charge" -> listOf(Hit(tick, 0.25f + 0.75f * amount))
      "crumble" -> listOf(
        Hit(click, 1f), Hit(tick, 0.8f, 40), Hit(tick, 0.5f, 50), Hit(fall, 0.4f, 30)
      )
      else -> null
    }
  }
}

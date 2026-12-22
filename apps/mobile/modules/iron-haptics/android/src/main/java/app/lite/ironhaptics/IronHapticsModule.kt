package app.lite.ironhaptics

import android.content.Context
import android.media.AudioAttributes
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import io.github.expo.modules.v2.react.androidContext

/**
 * Haptics with strength. expo-haptics plays fixed system effects, and here a 25 kg plate has to
 * land harder than a 2.5. Patterns come from src/ui/haptic-patterns.ts as text, so this file never
 * changes when a pattern does.
 */
@ExpoModule("IronHaptics")
class IronHapticsModule : Module() {
  /**
   * `parts` is "thud@0.8+30,click@1.0+0": a primitive, its strength (0 to 1) and the pause before
   * it in ms. Phones without those primitives play `wave`, "18:200,40:0,30:255": ms and strength
   * (0 to 255). Returns false when the phone can do neither, so JS can fall back.
   */
  @JS
  fun play(parts: String, wave: String): Boolean {
    val vibrator = vibrator() ?: return false
    if (!vibrator.hasVibrator() || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
    val effect = composition(vibrator, parts) ?: waveform(vibrator, wave) ?: return false
    try {
      // Touch feedback, so the system's vibration settings and Do Not Disturb still decide.
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        vibrator.vibrate(
          effect,
          VibrationAttributes.createForUsage(VibrationAttributes.USAGE_TOUCH)
        )
      } else {
        @Suppress("DEPRECATION")
        vibrator.vibrate(
          effect,
          AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION).build()
        )
      }
    } catch (_: RuntimeException) {
      // Feedback only. Never worth a crash mid-set.
      return false
    }
    return true
  }

  private fun vibrator(): Vibrator? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      (androidContext.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)
        ?.defaultVibrator
    } else {
      @Suppress("DEPRECATION")
      androidContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    }

  private fun composition(vibrator: Vibrator, parts: String): VibrationEffect? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || parts.isEmpty()) return null
    val steps = parts.split(",").mapNotNull { part ->
      val name = part.substringBefore("@")
      val scale = part.substringAfter("@").substringBefore("+").toFloatOrNull() ?: return null
      val delay = part.substringAfter("+", "0").toIntOrNull() ?: 0
      val id = when (name) {
        "click" -> VibrationEffect.Composition.PRIMITIVE_CLICK
        "tick" -> VibrationEffect.Composition.PRIMITIVE_TICK
        "low" -> VibrationEffect.Composition.PRIMITIVE_LOW_TICK
        "thud" -> VibrationEffect.Composition.PRIMITIVE_THUD
        "spin" -> VibrationEffect.Composition.PRIMITIVE_SPIN
        "rise" -> VibrationEffect.Composition.PRIMITIVE_QUICK_RISE
        "fall" -> VibrationEffect.Composition.PRIMITIVE_QUICK_FALL
        else -> return null
      }
      Triple(id, scale.coerceIn(0f, 1f), delay.coerceAtLeast(0))
    }
    val ids = steps.map { it.first }.distinct().toIntArray()
    if (ids.isEmpty() || !vibrator.areAllPrimitivesSupported(*ids)) return null
    val composition = VibrationEffect.startComposition()
    for ((id, scale, delay) in steps) composition.addPrimitive(id, scale, delay)
    return composition.compose()
  }

  private fun waveform(vibrator: Vibrator, wave: String): VibrationEffect? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || wave.isEmpty()) return null
    val steps = wave.split(",").map { it.split(":") }
    val timings = LongArray(steps.size) { steps[it][0].toLongOrNull() ?: 0L }
    val strengths = IntArray(steps.size) { (steps[it].getOrNull(1)?.toIntOrNull() ?: 0).coerceIn(0, 255) }
    if (timings.sum() <= 0L) return null
    // Without amplitude control any strength above 0 plays at full, so the rhythm still tells them apart.
    if (!vibrator.hasAmplitudeControl()) for (i in strengths.indices) if (strengths[i] > 0) strengths[i] = 255
    return VibrationEffect.createWaveform(timings, strengths, -1)
  }
}

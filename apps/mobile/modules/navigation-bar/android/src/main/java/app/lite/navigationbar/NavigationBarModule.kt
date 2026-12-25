package app.lite.navigationbar

import android.graphics.Color
import android.os.Build
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import io.github.expo.modules.v2.ExpoModule
import io.github.expo.modules.v2.JS
import io.github.expo.modules.v2.Module
import io.github.expo.modules.v2.react.currentActivity

/** 80%, the same as Android 15 gives the strip whatever alpha it's asked for. */
private const val STRIP_ALPHA = 0xCC

/**
 * The system's own bar with three buttons (docs/UI.md, "Navigation bar"). React Native sets its
 * buttons once, from the mode the window starts in, and Android picks the strip under them.
 */
@ExpoModule("NavigationBar")
class NavigationBarModule : Module() {
  /** `color` is what the app draws behind the bar, as #RRGGBB. With gestures there's no strip. */
  @JS
  fun paint(color: String, darkButtons: Boolean) {
    // Before Android 8 the buttons are always light, and React Native keeps the strip dark.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val activity = currentActivity ?: return
    activity.runOnUiThread {
      val window = activity.window ?: return@runOnUiThread
      val view = window.decorView
      // Once the view is in its window, which is when it has insets.
      view.post {
        // Only buttons take taps there. The gesture handle leaves them to the app.
        val buttons = (ViewCompat.getRootWindowInsets(view)
          ?.getInsets(WindowInsetsCompat.Type.tappableElement())?.bottom ?: 0) > 0
        val rgb = Color.parseColor(color)
        @Suppress("DEPRECATION")
        window.navigationBarColor =
          if (buttons) Color.argb(STRIP_ALPHA, Color.red(rgb), Color.green(rgb), Color.blue(rgb))
          else Color.TRANSPARENT
        WindowInsetsControllerCompat(window, view).isAppearanceLightNavigationBars = darkButtons
      }
    }
  }
}

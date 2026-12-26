package app.lite.restnotification

import android.app.AlarmManager
import android.app.AutomaticZenRule
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.service.notification.Condition
import android.service.notification.ZenPolicy
import android.util.Log
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import java.lang.ref.WeakReference

/** How often [Quiet] checks that the app still runs. Doze can stretch it to about 9 minutes. */
private const val CHECK_MS = 5 * 60_000L

/**
 * "Quiet other apps" (docs/UI.md, "Zen"): lite's own Do Not Disturb mode, next to the phone's own,
 * which it never changes. Android keeps a mode on after the app that turned it on is gone, also over
 * a restart. So while it's on, an alarm checks that the app still runs and was in front lately, and
 * ends it if not.
 */
internal object Quiet {
  /** The app that turned it on. Null in a process Android started for the alarm. */
  private var app: WeakReference<ReactContext>? = null

  /** When lite was last in front, in ms since the phone started. */
  private var frontAt = 0L

  /** Android 11: the first that tells which kinds of alert get through now. */
  val supported get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R

  fun allowed(context: Context) = manager(context).isNotificationPolicyAccessGranted

  /**
   * Does nothing without the user's permission. Turned off in Android's settings, it stays off.
   * JS calls it again whenever lite comes to the front or leaves it.
   */
  @Synchronized
  fun set(context: ReactContext, on: Boolean) {
    app = if (on) WeakReference(context) else null
    frontAt = SystemClock.elapsedRealtime()
    // Zen works without it, so a phone that refuses must not stop Zen.
    runCatching { if (on && supported && allowed(context)) turnOn(context) else turnOff(context) }
      .onFailure(::warn)
  }

  @Synchronized
  fun check(context: Context) {
    val react = app?.get()
    val runs = react != null && react.hasActiveReactInstance() &&
      react.lifecycleState != LifecycleState.BEFORE_CREATE
    val inFront = react?.lifecycleState == LifecycleState.RESUMED
    val now = SystemClock.elapsedRealtime()
    if (inFront) frontAt = now
    if (!isOn(context)) return
    // Before turning it off, which cancels this again. If that fails, the next check tries again.
    schedule(context, true)
    if (!staysQuiet(runs, inFront, now - frontAt)) runCatching { turnOff(context) }.onFailure(::warn)
  }

  /**
   * Whether this is the only Do Not Disturb that's on. It's meant for other apps, so lite's alerts
   * may pass it. With the user's own on too, that one decides.
   */
  fun isAlone(context: Context): Boolean {
    val manager = manager(context)
    if (!isOn(context) || manager.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_PRIORITY)
      return false
    val lite = rules(manager).values.firstOrNull()?.zenPolicy ?: return false
    return letsThrough(allows(lite), manager.consolidatedNotificationPolicy.priorityCategories)
  }

  private fun warn(e: Throwable) {
    Log.w("lite", "Couldn't change Do Not Disturb", e)
  }

  private fun turnOn(context: Context) {
    val manager = manager(context)
    prefs(context).edit().putBoolean(ON, true).commit()
    schedule(context, true)
    val id = rules(manager).keys.firstOrNull() ?: manager.addAutomaticZenRule(rule(context)) ?: return
    manager.setAutomaticZenRuleState(id, condition(context, Condition.STATE_TRUE))
  }

  private fun turnOff(context: Context) {
    if (!isOn(context)) return
    val manager = manager(context)
    // Taking the permission back removes the mode too.
    if (allowed(context))
      for (id in rules(manager).keys)
        manager.setAutomaticZenRuleState(id, condition(context, Condition.STATE_FALSE))
    schedule(context, false)
    prefs(context).edit().putBoolean(ON, false).commit()
  }

  private fun rule(context: Context) = AutomaticZenRule(
    "Lite Zen",
    null,
    // Android opens this from the mode's settings.
    context.packageManager.getLaunchIntentForPackage(context.packageName)?.component,
    conditionId(context),
    // What it doesn't name follows the phone's own settings. Notifications still collect in the shade.
    ZenPolicy.Builder()
      .disallowAllSounds()
      .allowCalls(ZenPolicy.PEOPLE_TYPE_ANYONE)
      .allowRepeatCallers(true)
      .allowAlarms(true)
      .allowMedia(true)
      .allowSystem(true)
      .showPeeking(false)
      .showFullScreenIntent(false)
      .showInAmbientDisplay(false)
      .showLights(false)
      .showStatusBarIcons(true)
      .showBadges(true)
      .showInNotificationList(true)
      .build(),
    NotificationManager.INTERRUPTION_FILTER_PRIORITY,
    true
  )

  private fun conditionId(context: Context) =
    Uri.Builder().scheme(Condition.SCHEME).authority(context.packageName).appendPath("zen").build()

  private fun condition(context: Context, state: Int) =
    Condition(conditionId(context), if (state == Condition.STATE_TRUE) "In Zen" else "Not in Zen", state)

  /** The kinds of alert this policy names as allowed, as [NotificationManager.Policy] writes them. */
  private fun allows(policy: ZenPolicy) = listOf(
    policy.priorityCategoryCalls to NotificationManager.Policy.PRIORITY_CATEGORY_CALLS,
    policy.priorityCategoryRepeatCallers to NotificationManager.Policy.PRIORITY_CATEGORY_REPEAT_CALLERS,
    policy.priorityCategoryAlarms to NotificationManager.Policy.PRIORITY_CATEGORY_ALARMS,
    policy.priorityCategoryMedia to NotificationManager.Policy.PRIORITY_CATEGORY_MEDIA,
    policy.priorityCategorySystem to NotificationManager.Policy.PRIORITY_CATEGORY_SYSTEM
  ).filter { it.first == ZenPolicy.STATE_ALLOW }.fold(0) { all, (_, kind) -> all or kind }

  /** Lite's own only. Throws without the permission. */
  private fun rules(manager: NotificationManager): Map<String, AutomaticZenRule> =
    if (manager.isNotificationPolicyAccessGranted) manager.automaticZenRules else emptyMap()

  private fun schedule(context: Context, on: Boolean) {
    val alarms = context.getSystemService(AlarmManager::class.java)
    val pending = PendingIntent.getBroadcast(
      context,
      0,
      Intent(context, QuietCheckReceiver::class.java),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
    if (on) alarms.setExactOrLate(System.currentTimeMillis() + CHECK_MS, pending) else alarms.cancel(pending)
  }

  private fun manager(context: Context) = context.getSystemService(NotificationManager::class.java)

  private const val ON = "quiet"
  private fun prefs(context: Context) = context.getSharedPreferences("rest_timer", Context.MODE_PRIVATE)
  private fun isOn(context: Context) = prefs(context).getBoolean(ON, false)
}

/** Runs every [CHECK_MS] while the quiet is on, and after the phone restarts. */
class QuietCheckReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = Quiet.check(context)
}

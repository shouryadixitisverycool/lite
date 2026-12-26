package app.lite.restnotification

// No Android types here, so the tests in src/test run on a plain JVM.

/** What "+1 min" adds. */
internal const val MORE_MS = 60_000L

/** How long a rest stays on the lock screen once it's over. REST_STALE_MS in src/workout/saved-rest.ts must match. */
internal const val STALE_MS = 30 * 60_000L

/**
 * What a rest belongs to: an even set, or one side of a split set. Each has its own notification,
 * alarm and place in [RestStore], so the two sides can rest at once.
 */
internal enum class Side(
  /** As JS sends it. In src/ui/rest-notification.android.ts too. */
  val id: String,
  val notificationId: Int
) {
  EVEN("", 1), LEFT("left", 2), RIGHT("right", 3);

  /** EVEN keeps the keys from before there were sides, so a rest survives the app's update. */
  val keySuffix get() = if (this == EVEN) "" else "_$id"

  /** "Resting", or "Left resting". Null when the rest is gone. */
  fun title(phase: Rest.Phase): String? {
    val text = when (phase) {
      Rest.Phase.RESTING -> "resting"
      Rest.Phase.READY -> "ready"
      Rest.Phase.OVER -> "rest over"
      Rest.Phase.GONE -> return null
    }
    return (if (this == EVEN) text else "$id $text").replaceFirstChar(Char::uppercaseChar)
  }

  companion object {
    /** Null, from an alarm or button made before there were sides, is EVEN. */
    fun of(id: String?) = entries.firstOrNull { it.id == id } ?: EVEN
  }
}

/** One rest, in epoch ms. The phases are the ones in packages/core/src/rest-timer.ts. */
internal data class Rest(
  val startedAt: Long,
  val endsAt: Long,
  val overAt: Long,
  val goneAt: Long,
  val countUp: Boolean,
  /** "Bench press, set 2". Empty when no set started the rest. */
  val label: String = "",
  /** Whether this side is lifted next. The other one alerts when it's ready, but not when it's over. */
  val upNext: Boolean = true
) {
  enum class Phase { RESTING, READY, OVER, GONE }

  fun phase(now: Long): Phase = when {
    now < endsAt -> Phase.RESTING
    now < overAt -> Phase.READY
    now < goneAt -> Phase.OVER
    else -> Phase.GONE
  }

  /** Whether the phase it is in should be heard or felt. */
  fun alerts(now: Long): Boolean = when (phase(now)) {
    Phase.READY -> true
    Phase.OVER -> upNext
    else -> false
  }

  /** When the notification has to change next, or null when it doesn't. */
  fun nextChangeAt(now: Long): Long? = when (phase(now)) {
    Phase.RESTING -> endsAt
    Phase.READY -> overAt
    else -> null
  }

  /** A minute more. After the end it rests again, for a minute from now. The later phases keep their length. */
  fun plusMinute(now: Long): Rest {
    val by = maxOf(endsAt, now) + MORE_MS - endsAt
    return copy(endsAt = endsAt + by, overAt = overAt + by, goneAt = goneAt + by)
  }

  companion object {
    /** A rest as JS sends it, without `goneAt`: a @JS function takes at most 8 arguments. */
    fun of(startedAt: Long, endsAt: Long, overAt: Long, countUp: Boolean, label: String, upNext: Boolean) =
      Rest(startedAt, endsAt, overAt, goneAt = overAt + STALE_MS, countUp, label, upNext)
  }
}

/**
 * What the notification's buttons did to a rest that JS set, kept until JS has saved it.
 * `startedAt` and `knownEnds` name the rest as JS may still have it, so it can't touch a newer one.
 */
internal data class RestChange(
  val startedAt: Long,
  /** The end before each press. JS may have applied some of them, but not the last. */
  val knownEnds: List<Long>,
  /** The new end, or null when Stop ended the rest. */
  val endsAt: Long?
) {
  /** JS still has a rest from before the last press. */
  fun replaces(rest: Rest) = rest.startedAt == startedAt && rest.endsAt in knownEnds

  /** JS has what the press made, no rest (null) after Stop. It may still be saving it. */
  fun madeOf(rest: Rest?) =
    if (rest == null) endsAt == null else rest.startedAt == startedAt && rest.endsAt == endsAt

  companion object {
    /** `after` is null for Stop. A second press adds to the first until JS has saved that one. */
    fun of(earlier: RestChange?, before: Rest, after: Rest?) = RestChange(
      before.startedAt,
      earlier?.takeIf { it.madeOf(before) }?.knownEnds.orEmpty() + before.endsAt,
      after?.endsAt
    )
  }
}

/** What [RestStore] keeps: the rest on the lock screen and the presses JS hasn't saved. */
internal data class RestState(val rest: Rest?, val change: RestChange?) {
  /**
   * JS started, moved or ended (null) the rest. A press JS hasn't read yet wins over the rest it
   * replaced: JS is about to catch up.
   */
  fun set(next: Rest?): RestState =
    if (next != null && change?.replaces(next) == true) this
    else RestState(next, change?.takeIf { it.madeOf(next) })

  /** Stop or "+1 min". */
  fun press(stop: Boolean, now: Long): RestState {
    if (rest == null) return this
    val next = if (stop) null else rest.plusMinute(now)
    return RestState(next, RestChange.of(change, rest, next))
  }

  /** JS saved this change. A press since then made another one, which stays. */
  fun acknowledge(saved: RestChange?): RestState =
    if (saved == change) copy(change = null) else this
}

/** Two short pulses. The gap at the end keeps a repeat from running into them. */
private val SHORT_VIBRATION = longArrayOf(0, 300, 200, 300, 700)
/** Three of a second each, with the gap at the start. */
private val LONG_VIBRATION = longArrayOf(300, 1000, 300, 1000, 300, 1000)

/** How a phase alerts, from the app's Settings. The defaults match src/workout/rest-settings.ts. */
internal data class AlertSettings(
  val sound: Boolean = false,
  val vibration: Boolean = true,
  /** Three long pulses in place of two short ones. Only counts with `vibration`. */
  val longVibration: Boolean = false,
  /** Repeats the alert until someone reacts to it. */
  val keepRinging: Boolean = false
) {
  /**
   * With the app in front JS plays a haptic, which is enough unless the alert should be heard or
   * go on.
   */
  val alertsInFront get() = sound || (vibration && keepRinging)

  /**
   * What to do when a phase begins. JS and the alarm can both report it, and the second one finds it
   * `posted`. Posting again would cut the alert short, or repeat it once the user left the app.
   * Not `wanted` is a phase that only changes the text, see [Rest.alerts].
   */
  fun announce(inFront: Boolean, posted: Boolean, wanted: Boolean = true): Announce = when {
    posted -> Announce.NOTHING
    !wanted -> Announce.SILENT
    !inFront || alertsInFront -> Announce.ALERT
    else -> Announce.SILENT
  }

  /** Off and on in turn, in ms. Only for `vibration`. */
  val pattern get() = if (longVibration) LONG_VIBRATION else SHORT_VIBRATION

  /** Android fixes a channel's sound and vibration when it is made, so each mix has its own. */
  val channelId get() = "rest_timer_2" + (if (sound) "_sound" else "") +
    (if (!vibration) "" else if (longVibration) "_long" else "_short")

  val channelName: String get() {
    val pulses = if (longVibration) "long vibration" else "vibration"
    return "Rest timer, " + when {
      sound && vibration -> "sound and $pulses"
      sound -> "sound"
      vibration -> pulses
      else -> "silent"
    }
  }

  companion object {
    val ALL = listOf(true, false).flatMap { sound ->
      listOf(
        AlertSettings(sound, vibration = false),
        AlertSettings(sound),
        AlertSettings(sound, longVibration = true)
      )
    }
  }
}

/**
 * Whether Do Not Disturb lets the alert through. The user can allow its channel, which counts only
 * under "priority only", not under "alarms only" or total silence.
 */
internal fun getsPastDoNotDisturb(off: Boolean, priorityOnly: Boolean, allowed: Boolean) =
  off || (priorityOnly && allowed)

/** How long the quiet outlasts lite's last time in front, so a forgotten workout can't mute the phone all night. */
internal const val QUIET_AWAY_MS = 60 * 60_000L

/** Whether lite's own Do Not Disturb stays on. `awayMs` counts from when lite was last in front. */
internal fun staysQuiet(runs: Boolean, inFront: Boolean, awayMs: Long) =
  runs && (inFront || awayMs < QUIET_AWAY_MS)

/**
 * Whether everything lite's own Do Not Disturb allows still gets through. If not, the user's own is
 * on as well, because Android then allows only what both do. Both are bits of Android's Policy.
 */
internal fun letsThrough(byLite: Int, now: Int) = byLite and now == byLite

internal enum class Announce { NOTHING, SILENT, ALERT }

/** A phase of a rest, as last put on the lock screen. */
internal data class Posted(val rest: Rest, val phase: Rest.Phase)

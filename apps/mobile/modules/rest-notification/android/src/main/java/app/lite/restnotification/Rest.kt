package app.lite.restnotification

// No Android types here, so the tests in src/test run on a plain JVM.

/** What "+1 min" adds. */
internal const val MORE_MS = 60_000L

/** One rest, in epoch ms. The phases are the ones in packages/core/src/rest-timer.ts. */
internal data class Rest(
  val startedAt: Long,
  val endsAt: Long,
  val overAt: Long,
  val goneAt: Long,
  val countUp: Boolean,
  /** "Bench press, set 2". Empty when no set started the rest. */
  val label: String = ""
) {
  enum class Phase { RESTING, READY, OVER, GONE }

  fun phase(now: Long): Phase = when {
    now < endsAt -> Phase.RESTING
    now < overAt -> Phase.READY
    now < goneAt -> Phase.OVER
    else -> Phase.GONE
  }

  /** When the next alert is due, or null when none is left. */
  fun nextAlertAt(now: Long): Long? = when (phase(now)) {
    Phase.RESTING -> endsAt
    Phase.READY -> overAt
    else -> null
  }

  /** A minute more. After the end it rests again, for a minute from now. The later phases keep their length. */
  fun plusMinute(now: Long): Rest {
    val by = maxOf(endsAt, now) + MORE_MS - endsAt
    return copy(endsAt = endsAt + by, overAt = overAt + by, goneAt = goneAt + by)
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

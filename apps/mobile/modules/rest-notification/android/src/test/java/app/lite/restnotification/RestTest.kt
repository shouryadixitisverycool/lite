package app.lite.restnotification

import app.lite.restnotification.Rest.Phase
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RestTest {
  private val rest = Rest(1_000, 91_000, 181_000, 1_981_000, countUp = false, label = "Bench press, set 2")

  @Test
  fun `each phase starts on its own time`() {
    val at = { now: Long -> rest.phase(now) }
    assertEquals(Phase.RESTING, at(90_999))
    assertEquals(Phase.READY, at(91_000))
    assertEquals(Phase.OVER, at(181_000))
    assertEquals(Phase.GONE, at(1_981_000))
  }

  @Test
  fun `a rest leaves the lock screen 30 minutes after it's over`() {
    assertEquals(rest, Rest.of(1_000, 91_000, 181_000, countUp = false, label = "Bench press, set 2", upNext = true))
    assertEquals(30 * 60_000L, rest.goneAt - rest.overAt)
  }

  @Test
  fun `the notification changes at ready and over, then never`() {
    assertEquals(91_000L, rest.nextChangeAt(1_000))
    assertEquals(181_000L, rest.nextChangeAt(91_000))
    assertNull(rest.nextChangeAt(181_000))
  }

  @Test
  fun `a minute more while resting moves the end and keeps the rest`() {
    assertEquals(
      rest.copy(endsAt = 151_000, overAt = 241_000, goneAt = 2_041_000),
      rest.plusMinute(50_000)
    )
  }

  @Test
  fun `a minute more after the end rests for a minute from now`() {
    for (now in listOf(91_000L, 100_000L, 200_000L)) {
      val next = rest.plusMinute(now)
      assertEquals(now + MORE_MS, next.endsAt)
      assertEquals(Phase.RESTING, next.phase(now))
      assertEquals(rest.startedAt, next.startedAt)
      assertEquals(rest.overAt - rest.endsAt, next.overAt - next.endsAt)
      assertEquals(rest.goneAt - rest.overAt, next.goneAt - next.overAt)
    }
  }

  @Test
  fun `presses that JS has not saved add up to one change`() {
    val once = rest.plusMinute(50_000)
    val first = RestChange.of(null, rest, once)
    assertEquals(RestChange(1_000, listOf(91_000), 151_000), first)
    val twice = once.plusMinute(51_000)
    val second = RestChange.of(first, once, twice)
    assertEquals(RestChange(1_000, listOf(91_000, 151_000), 211_000), second)
    // JS may have applied the first press by now, or neither.
    assertEquals(listOf(true, true), listOf(second.replaces(rest), second.replaces(once)))
    val stop = RestChange.of(second, twice, null)
    assertEquals(RestChange(1_000, listOf(91_000, 151_000, 211_000), null), stop)
    assertEquals(true, stop.replaces(twice))
  }

  @Test
  fun `a change knows the rest it replaced from the one it made and a newer one`() {
    val more = rest.plusMinute(50_000)
    val change = RestChange.of(null, rest, more)
    assertEquals(listOf(true, false), listOf(change.replaces(rest), change.madeOf(rest)))
    assertEquals(listOf(false, true), listOf(change.replaces(more), change.madeOf(more)))
    val newer = rest.copy(startedAt = 2_000)
    assertEquals(listOf(false, false), listOf(change.replaces(newer), change.madeOf(newer)))
    val stop = RestChange.of(null, rest, null)
    assertEquals(listOf(false, true), listOf(stop.madeOf(rest), stop.madeOf(null)))
    assertEquals(false, change.madeOf(null))
  }

  @Test
  fun `a change left from another rest is not carried over`() {
    val old = RestChange(500, listOf(700), 91_000)
    assertEquals(RestChange(1_000, listOf(91_000), null), RestChange.of(old, rest, null))
  }

  @Test
  fun `a launch that shows the rest from before a press keeps the press`() {
    for (stop in listOf(false, true)) {
      val pressed = RestState(rest, null).press(stop, 50_000)
      assertEquals(pressed, pressed.set(rest))
      // JS caught up, and may still be saving.
      assertEquals(pressed, pressed.set(pressed.rest))
    }
  }

  @Test
  fun `a second press survives JS showing the first, or the rest from before both`() {
    val once = RestState(rest, null).press(false, 50_000)
    for (stop in listOf(false, true)) {
      val twice = once.press(stop, 51_000)
      assertEquals(twice, twice.set(rest))
      assertEquals(twice, twice.set(once.rest))
      // JS has only saved the first by now.
      assertEquals(twice, twice.acknowledge(once.change))
      assertEquals(RestState(twice.rest, null), twice.acknowledge(twice.change))
    }
  }

  @Test
  fun `a newer rest, a moved one or Skip drops the press`() {
    val pressed = RestState(rest, null).press(false, 50_000)
    for (next in listOf(rest.copy(startedAt = 2_000), rest.copy(endsAt = 166_000), null))
      assertEquals(RestState(next, null), pressed.set(next))
  }

  @Test
  fun `a press without a rest does nothing`() {
    val none = RestState(null, null)
    assertEquals(none, none.press(false, 50_000))
  }

  @Test
  fun `nothing counts down again once the rest ended`() {
    assertEquals(Clock(91_000, down = true), rest.clock(90_999))
    // Ready and over both count from the end.
    for (now in listOf(91_000L, 180_999L, 181_000L, 1_900_000L))
      assertEquals(Clock(91_000, down = false), rest.clock(now))
    for (now in listOf(1_000L, 91_000L, 181_000L))
      assertEquals(Clock(1_000, down = false), rest.copy(countUp = true).clock(now))
  }

  @Test
  fun `a new label or clock is not another phase, and more time is another rest`() {
    val ready = Posted(rest, Phase.READY)
    assertTrue(ready.shows(rest.copy(label = "", countUp = true, upNext = false), 91_000))
    assertFalse(ready.shows(rest, 181_000))
    assertFalse(ready.shows(rest.plusMinute(91_000), 151_000))
  }

  @Test
  fun `a phase nobody announced is found when the app comes back before the alarm`() {
    val resting = Posted(rest, Phase.RESTING)
    assertFalse(resting.missed(rest, 90_999))
    assertTrue(resting.missed(rest, 91_000))
    assertFalse(Posted(rest, Phase.READY).missed(rest, 91_000))
    assertTrue(Posted(rest, Phase.READY).missed(rest, 181_000))
    assertFalse(resting.missed(rest.copy(endsAt = 80_000), 91_000))
  }

  @Test
  fun `each mix that a channel plays has its own, and one that repeats keeps the ID it had`() {
    assertEquals(6, AlertSettings.ALL.map { it.channelId }.toSet().size)
    assertEquals(6, AlertSettings.ALL.map { it.channelName }.toSet().size)
    // A new ID here loses what people changed in Android's settings.
    assertEquals("rest_timer_2", AlertSettings().channelId)
    assertEquals("rest_timer_2_sound", AlertSettings(sound = true).channelId)
    assertEquals("rest_timer_2_short", AlertSettings(keepRinging = true).channelId)
    assertEquals("rest_timer_2_sound_long", AlertSettings(sound = true, longVibration = true, keepRinging = true).channelId)
    // 1.12.0 used this one for the default.
    assertEquals("rest_timer_2_short", AlertSettings().vibratingChannelId)
  }

  @Test
  fun `the phone buzzes once, from lite unless the channel can repeat it`() {
    for (alerts in AlertSettings.ALL) {
      // The channel is muted, such as on silent or in battery saver.
      assertEquals(alerts.vibration, alerts.buzzes(channelHeard = false))
      assertEquals(alerts.vibration && !alerts.keepRinging, alerts.buzzes(channelHeard = true))
    }
  }

  @Test
  fun `on vibrate, the sound's channel is left out so Android doesn't buzz for it too`() {
    val both = AlertSettings(sound = true)
    assertEquals(both, both.forRinger(playsSounds = true))
    assertEquals(AlertSettings(), both.forRinger(playsSounds = false))
    val sound = AlertSettings(sound = true, vibration = false)
    assertEquals(sound, sound.forRinger(playsSounds = false))
    val ringing = both.copy(keepRinging = true)
    assertEquals(ringing, ringing.forRinger(playsSounds = false))
  }

  @Test
  fun `it buzzes for a second and a half, or three when long is picked`() {
    fun pulses(alerts: AlertSettings) = alerts.pattern.filterIndexed { i, _ -> i % 2 == 1 }
    assertEquals(listOf(500L, 500L, 500L), pulses(AlertSettings()))
    assertEquals(listOf(1000L, 1000L, 1000L), pulses(AlertSettings(longVibration = true)))
  }

  @Test
  fun `the notification alerts with the app in front only when a buzz is not enough`() {
    assertFalse(AlertSettings().alertsInFront)
    assertTrue(AlertSettings(sound = true, vibration = false).alertsInFront)
    assertTrue(AlertSettings(keepRinging = true).alertsInFront)
    assertFalse(AlertSettings(vibration = false, keepRinging = true).alertsInFront)
  }

  @Test
  fun `do not disturb mutes the alert, unless it is priority only and the user allowed it`() {
    assertTrue(getsPastDoNotDisturb(off = true, priorityOnly = false, allowed = false))
    assertTrue(getsPastDoNotDisturb(off = false, priorityOnly = true, allowed = true))
    assertFalse(getsPastDoNotDisturb(off = false, priorityOnly = true, allowed = false))
    assertFalse(getsPastDoNotDisturb(off = false, priorityOnly = false, allowed = true))
  }

  @Test
  fun `a phase alerts once, whichever of JS and the alarm sees it first`() {
    val loud = AlertSettings(sound = true)
    assertEquals(Announce.ALERT, loud.announce(inFront = true, posted = false))
    assertEquals(Announce.NOTHING, loud.announce(inFront = true, posted = true))
    // The buzz is enough.
    assertEquals(Announce.SILENT, AlertSettings().announce(inFront = true, posted = false))
  }

  @Test
  fun `the alarm alerts with the app away, unless the phase was announced before you left`() {
    for (alerts in AlertSettings.ALL) {
      assertEquals(Announce.ALERT, alerts.announce(inFront = false, posted = false))
      assertEquals(Announce.NOTHING, alerts.announce(inFront = false, posted = true))
    }
  }

  @Test
  fun `the side that is not up next alerts when it is ready, and changes to over without a sound`() {
    val other = rest.copy(upNext = false)
    assertEquals(listOf(false, true, true, false), listOf(1_000L, 91_000L, 181_000L, 1_981_000L).map(rest::alerts))
    assertEquals(listOf(false, true, false, false), listOf(1_000L, 91_000L, 181_000L, 1_981_000L).map(other::alerts))
    assertEquals(181_000L, other.nextChangeAt(91_000))
    val loud = AlertSettings(sound = true)
    assertEquals(Announce.SILENT, loud.announce(inFront = false, posted = false, wanted = false))
    assertEquals(Announce.NOTHING, loud.announce(inFront = false, posted = true, wanted = false))
  }

  @Test
  fun `the title names the side, and an even set's stays as it was`() {
    val titles = { side: Side -> Phase.entries.map(side::title) }
    assertEquals(listOf("Resting", "Ready", "Rest over", null), titles(Side.EVEN))
    assertEquals(listOf("Left resting", "Left ready", "Left rest over", null), titles(Side.LEFT))
    assertEquals("Right ready", Side.RIGHT.title(Phase.READY))
  }

  @Test
  fun `each side has its own notification and keys, and an even set keeps the old ones`() {
    assertEquals(3, Side.entries.map { it.notificationId }.toSet().size)
    assertEquals(3, Side.entries.map { it.keySuffix }.toSet().size)
    assertEquals(listOf(1, ""), listOf(Side.EVEN.notificationId, Side.EVEN.keySuffix))
  }

  @Test
  fun `an alarm or button without a side is for an even set`() {
    assertEquals(listOf(Side.EVEN, Side.EVEN, Side.LEFT, Side.RIGHT), listOf(null, "", "left", "right").map(Side::of))
  }

  @Test
  fun `a press on one side keeps whether it is up next`() {
    val pressed = RestState(rest.copy(upNext = false), null).press(false, 50_000)
    assertEquals(false, pressed.rest?.upNext)
    // Picking the other side moves it, and the press still waits for JS.
    val moved = pressed.set(pressed.rest?.copy(upNext = true))
    assertEquals(listOf(true, pressed.change), listOf(moved.rest?.upNext, moved.change))
  }

  @Test
  fun `lite's own Do Not Disturb is alone while everything it allows gets through`() {
    val (calls, alarms, system, reminders) = listOf(8, 32, 128, 1)
    val lite = calls or alarms or system
    assertEquals(true, letsThrough(lite, lite))
    assertEquals(true, letsThrough(lite, lite or reminders))
    // The user's own is on too, and mutes system sounds.
    assertEquals(false, letsThrough(lite, calls or alarms))
  }

  @Test
  fun `the quiet ends an hour after lite was in front, or once lite is gone`() {
    assertEquals(true, staysQuiet(runs = true, inFront = false, awayMs = QUIET_AWAY_MS - 1))
    assertEquals(false, staysQuiet(runs = true, inFront = false, awayMs = QUIET_AWAY_MS))
    assertEquals(true, staysQuiet(runs = true, inFront = true, awayMs = QUIET_AWAY_MS))
    assertEquals(false, staysQuiet(runs = false, inFront = false, awayMs = 0))
  }
}

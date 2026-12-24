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
  fun `alerts are due at ready and over, then never`() {
    assertEquals(91_000L, rest.nextAlertAt(1_000))
    assertEquals(181_000L, rest.nextAlertAt(91_000))
    assertNull(rest.nextAlertAt(181_000))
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
  fun `each mix of sound and vibration has its own channel, with the short one by default`() {
    assertEquals(6, AlertSettings.ALL.map { it.channelId }.toSet().size)
    assertEquals(6, AlertSettings.ALL.map { it.channelName }.toSet().size)
    // A new ID here loses what people changed in Android's settings.
    assertEquals("rest_timer_2_short", AlertSettings().channelId)
    assertEquals(AlertSettings().channelId, AlertSettings(keepRinging = true).channelId)
    assertEquals(
      AlertSettings(vibration = false).channelId,
      AlertSettings(vibration = false, longVibration = true).channelId
    )
  }

  @Test
  fun `it vibrates in two short pulses, or three long ones when picked`() {
    fun pulses(alerts: AlertSettings) = alerts.pattern.filterIndexed { i, _ -> i % 2 == 1 }
    assertEquals(listOf(300L, 300L), pulses(AlertSettings()))
    assertEquals(listOf(1000L, 1000L, 1000L), pulses(AlertSettings(longVibration = true)))
  }

  @Test
  fun `the notification alerts with the app in front only when a haptic is not enough`() {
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
    // The haptic is enough.
    assertEquals(Announce.SILENT, AlertSettings().announce(inFront = true, posted = false))
  }

  @Test
  fun `the alarm alerts with the app away, unless the phase was announced before you left`() {
    for (alerts in AlertSettings.ALL) {
      assertEquals(Announce.ALERT, alerts.announce(inFront = false, posted = false))
      assertEquals(Announce.NOTHING, alerts.announce(inFront = false, posted = true))
    }
  }
}

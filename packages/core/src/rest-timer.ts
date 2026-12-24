// The rest timer from docs/UI.md, "Rest timer". It keeps wall-clock times, never a running
// counter, so it stays right across backgrounding, and the watch gets `endsAt` as `restEndsAt`.
//
// The three phases follow LiftLog (AGPL-3.0, github.com/LiamMorrow/LiftLog at 2689afe):
// `app/src/components/workout/rest-timer.tsx` rests until `minRest`, is "ready" until `maxRest`,
// then counts up past it as "+m:ss". Lite has one `restSeconds` per entry, not a min and max,
// so the ready window lasts as long as the rest itself, as in LiftLog's default `Rest.medium`
// (90 s to 180 s, `app/src/models/blueprint-models/index.ts`).

export type RestPhase = "resting" | "ready" | "over";

/** Which way the time runs on screen. It changes only the label, never the phases. */
export type RestDirection = "down" | "up";

export interface RestTimer {
  /** Epoch ms when the set was logged. Moving `endsAt` leaves it alone. */
  startedAt: number;
  /** Epoch ms when the rest is up and the timer turns ready. */
  endsAt: number;
  /** How long ready lasts, in ms. Over starts at `endsAt + readyMs`. */
  readyMs: number;
}

/** The rest when an entry has no `restSeconds` and the phone has no other default. LiftLog's default `Rest.medium` starts ready at 90 s. */
export const DEFAULT_REST_SECONDS = 90;

/**
 * How long to rest after completing the set at `index` among an entry's set types, or null for
 * no rest: after a warm-up, or before a drop set (docs/UI.md, from Hevy and Flexify). While the
 * set has a side left to do (`sideOpen`), that side comes before the drop, so the logged one rests.
 */
export function restSecondsAfter(
  setTypes: readonly string[],
  index: number,
  restSeconds: number | null,
  defaultSeconds = DEFAULT_REST_SECONDS,
  sideOpen = false,
): number | null {
  if (setTypes[index] === "warmup") return null;
  if (setTypes[index + 1] === "drop" && !sideOpen) return null;
  return restSeconds === 0 ? null : (restSeconds ?? defaultSeconds);
}

export function startRest(nowMs: number, restSeconds: number): RestTimer {
  return {
    startedAt: nowMs,
    endsAt: nowMs + restSeconds * 1000,
    readyMs: restSeconds * 1000,
  };
}

/**
 * The phase at `nowMs` and the text to show. Counting down, that is the time left, or "+m:ss"
 * once over. Counting up, it is the time since `startedAt` in every phase.
 */
export function restState(
  timer: RestTimer,
  nowMs: number,
  direction: RestDirection = "down",
): { phase: RestPhase; label: string } {
  const overAt = timer.endsAt + timer.readyMs;
  const phase =
    nowMs < timer.endsAt ? "resting" : nowMs < overAt ? "ready" : "over";
  if (direction === "up")
    return {
      phase,
      label: clock(Math.max(0, nowMs - timer.startedAt), Math.floor),
    };
  if (phase === "over")
    return { phase, label: `+${clock(nowMs - overAt, Math.floor)}` };
  const until = phase === "resting" ? timer.endsAt : overAt;
  return { phase, label: clock(until - nowMs, Math.ceil) };
}

// Countdowns round up so "0:00" never shows while time is left. The count-up rounds down.
function clock(ms: number, round: (n: number) => number): string {
  const s = round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

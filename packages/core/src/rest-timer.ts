// The rest timer from docs/UI.md, "Rest timer". It keeps wall-clock times, never a running
// counter, so it stays right across backgrounding, and the watch gets `endsAt` as `restEndsAt`.
//
// The three phases follow LiftLog (AGPL-3.0, github.com/LiamMorrow/LiftLog at 2689afe):
// `app/src/components/workout/rest-timer.tsx` rests until `minRest`, is "ready" until `maxRest`,
// then counts up past it as "+m:ss". Lite has one `restSeconds` per entry, not a min and max,
// so the ready window lasts as long as the rest itself, as in LiftLog's default `Rest.medium`
// (90 s to 180 s, `app/src/models/blueprint-models/index.ts`).

export type RestPhase = "resting" | "ready" | "over";

export interface RestTimer {
  /** Epoch ms when the rest is up and the timer turns ready. */
  endsAt: number;
  /** How long ready lasts, in ms. Over starts at `endsAt + readyMs`. */
  readyMs: number;
}

/** The rest when an entry has no `restSeconds`. LiftLog's default `Rest.medium` starts ready at 90 s. */
export const DEFAULT_REST_SECONDS = 90;

/**
 * How long to rest after completing the set at `index` among an entry's set types, or null for
 * no rest: after a warm-up, or before a drop set (docs/UI.md, from Hevy and Flexify).
 */
export function restSecondsAfter(
  setTypes: readonly string[],
  index: number,
  restSeconds: number | null,
): number | null {
  if (setTypes[index] === "warmup" || setTypes[index + 1] === "drop")
    return null;
  return restSeconds === 0 ? null : (restSeconds ?? DEFAULT_REST_SECONDS);
}

export function startRest(nowMs: number, restSeconds: number): RestTimer {
  return { endsAt: nowMs + restSeconds * 1000, readyMs: restSeconds * 1000 };
}

/** The phase at `nowMs` and the text to show: time left, or "+m:ss" once over. */
export function restState(
  timer: RestTimer,
  nowMs: number,
): { phase: RestPhase; label: string } {
  const overAt = timer.endsAt + timer.readyMs;
  if (nowMs < timer.endsAt)
    return { phase: "resting", label: clock(timer.endsAt - nowMs, Math.ceil) };
  if (nowMs < overAt)
    return { phase: "ready", label: clock(overAt - nowMs, Math.ceil) };
  return { phase: "over", label: `+${clock(nowMs - overAt, Math.floor)}` };
}

// Countdowns round up so "0:00" never shows while time is left. The count-up rounds down.
function clock(ms: number, round: (n: number) => number): string {
  const s = round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

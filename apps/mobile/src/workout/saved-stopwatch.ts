import Storage from "expo-sqlite/kv-store";
import { inOrder } from "./saved-rest";
import { COUNTDOWN_S, firstAskS, type Stopwatch } from "./stopwatch";

// On this phone only, like the rest. Only the logged time syncs.
const KEY = "stopwatch";

export const saveStopwatch = (sw: Stopwatch | null): Promise<unknown> =>
  inOrder(() =>
    sw ? Storage.setItem(KEY, JSON.stringify(sw)) : Storage.removeItem(KEY),
  );

/** The saved stopwatch, or null when there is none or the value is unusable. */
export const loadStopwatch = (nowMs = Date.now()): Promise<Stopwatch | null> =>
  inOrder(async () => parse(await Storage.getItem(KEY), nowMs));

function parse(json: string | null, nowMs: number): Stopwatch | null {
  let value: Partial<Stopwatch> | null;
  try {
    value = JSON.parse(json ?? "null");
  } catch {
    return null;
  }
  const { workoutId, setId, startedAt, askAtS } = value ?? {};
  if (typeof workoutId !== "string" || typeof setId !== "string") return null;
  if (typeof startedAt !== "number") return null;
  // Further off than the countdown only when the phone's clock went back.
  if (startedAt > nowMs + COUNTDOWN_S * 1000) return null;
  const targetS = typeof value?.targetS === "number" ? value.targetS : null;
  return {
    workoutId,
    setId,
    startedAt,
    targetS,
    // Older versions didn't save it.
    askAtS: typeof askAtS === "number" ? askAtS : firstAskS(targetS, null),
  };
}

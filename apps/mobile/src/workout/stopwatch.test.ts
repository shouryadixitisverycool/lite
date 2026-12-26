import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadStopwatch, saveStopwatch } from "./saved-stopwatch";
import {
  asksStillGoing,
  digitsLabel,
  digitsToSeconds,
  keepGoing,
  pressTimeKey,
  type Stopwatch,
  secondsToDigits,
  spokenTime,
  startStopwatch,
  stopwatchState,
  timeDifference,
  timeLabel,
} from "./stopwatch";

const kv = vi.hoisted(() => new Map<string, string>());
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItem: async (key: string) => kv.get(key) ?? null,
    setItem: async (key: string, value: string) => void kv.set(key, value),
    removeItem: async (key: string) => void kv.delete(key),
  },
}));

const T0 = Date.parse("2026-06-17T12:00:00.000Z");
const HOUR = 3_600_000;

describe("stopwatchState", () => {
  const sw = startStopwatch("w1", "s1", T0, 90, null);

  it("counts 5, 4, 3, 2, 1 and never puts those seconds in the time", () => {
    const at = (ms: number) => stopwatchState(sw, T0 + ms);
    expect([0, 1000, 2000, 3000, 4000].map((ms) => at(ms).countdown)).toEqual([
      5, 4, 3, 2, 1,
    ]);
    expect(at(4999)).toEqual({ countdown: 1, seconds: 0 });
    expect(at(5000)).toEqual({ countdown: null, seconds: 0 });
    expect(at(5999).seconds).toBe(0);
    expect(at(47_000).seconds).toBe(42);
  });

  it("stops at the longest time a set can hold", () => {
    expect(stopwatchState(sw, T0 + 30 * HOUR).seconds).toBe(86_400);
  });
});

describe("Still going?", () => {
  const start = (targetS: number | null, lastS: number | null) =>
    startStopwatch("w1", "s1", T0, targetS, lastS);
  /** When the stopwatch shows `seconds`. */
  const at = (seconds: number) => T0 + (5 + seconds) * 1000;

  it.each([
    ["no plan and no last time", null, null, 600],
    ["a short plan and last time", 90, 72, 600],
    ["a long plan", 1200, 72, 2400],
    ["a long last time", 90, 1800, 3600],
  ])("asks at the right time with %s", (_, targetS, lastS, asksAt) => {
    const sw = start(targetS, lastS);
    expect(asksStillGoing(sw, T0)).toBe(false);
    expect(asksStillGoing(sw, at(asksAt) - 1)).toBe(false);
    expect(asksStillGoing(sw, at(asksAt))).toBe(true);
    expect(asksStillGoing(sw, at(asksAt + 7200))).toBe(true);
  });

  it("asks again at twice the time shown when you kept going", () => {
    const sw = keepGoing(start(90, null), at(2840));
    expect(asksStillGoing(sw, at(2840))).toBe(false);
    expect(asksStillGoing(sw, at(5679))).toBe(false);
    expect(asksStillGoing(sw, at(5680))).toBe(true);
    expect(sw).toEqual({ ...start(90, null), askAtS: 5680 });
  });

  it("doesn't ask at once when the phone's clock went back", () => {
    const sw = start(null, null);
    expect(asksStillGoing(sw, T0 - HOUR)).toBe(false);
    const kept = keepGoing(sw, T0 - HOUR);
    expect(asksStillGoing(kept, T0 - HOUR)).toBe(false);
    expect(asksStillGoing(kept, at(600))).toBe(true);
  });
});

describe("time text", () => {
  it.each([
    [0, "0:00", "0 seconds"],
    [1, "0:01", "1 second"],
    [42, "0:42", "42 seconds"],
    [60, "1:00", "1 minute"],
    [72, "1:12", "1 minute 12 seconds"],
    [605, "10:05", "10 minutes 5 seconds"],
    [3725, "1:02:05", "1 hour 2 minutes 5 seconds"],
  ])("shows %d seconds as %s and says %s", (s, label, spoken) => {
    expect(timeLabel(s)).toBe(label);
    expect(spokenTime(s)).toBe(spoken);
  });

  it("compares with last time, and says nothing when they match", () => {
    expect(timeDifference(72, 60)).toBe("12 s longer");
    expect(timeDifference(55, 60)).toBe("5 s shorter");
    expect(timeDifference(150, 60)).toBe("1:30 longer");
    expect(timeDifference(60, 60)).toBeNull();
  });
});

describe("typing a time", () => {
  const type = (keys: string, from = "") =>
    [...keys].reduce(pressTimeKey, { draft: from, fresh: true }).draft;

  it("fills digits from the right", () => {
    expect(["1", "11", "110"].map((k) => digitsLabel(type(k)))).toEqual([
      "0:01",
      "0:11",
      "1:10",
    ]);
    expect(digitsLabel("")).toBe("0:00");
    expect(digitsLabel(type("10205"))).toBe("1:02:05");
  });

  it.each([
    ["", 0],
    ["5", 5],
    ["90", 90],
    ["110", 70],
    ["1000", 600],
    ["10205", 3725],
    ["0110", 70],
  ])("reads the digits %j as %d seconds", (digits, seconds) => {
    expect(digitsToSeconds(digits)).toBe(seconds);
  });

  it("replaces the shown time on the first digit, and deletes from the right", () => {
    expect(type("45", secondsToDigits(72))).toBe("45");
    expect(digitsLabel(type("⌫", secondsToDigits(72)))).toBe("0:11");
    expect(secondsToDigits(5)).toBe("5");
    expect(secondsToDigits(3725)).toBe("10205");
  });

  it("takes six digits, up to hours", () => {
    expect(type("1234567")).toBe("123456");
  });
});

describe("saved stopwatch", () => {
  beforeEach(() => kv.clear());
  const sw = startStopwatch("w1", "s1", T0, 90, null);

  it("gives back the start time however long the app was closed", async () => {
    await saveStopwatch(sw);
    for (const at of [T0, T0 + 2 * HOUR])
      expect(await loadStopwatch(at)).toEqual(sw);
    await saveStopwatch(null);
    expect(await loadStopwatch(T0)).toBeNull();
  });

  it.each([
    "",
    "not json",
    "null",
    "[]",
    `{"workoutId":"w1","startedAt":${T0}}`,
    `{"setId":"s1","startedAt":${T0}}`,
    '{"workoutId":"w1","setId":"s1","startedAt":"soon"}',
    // The phone's clock went back an hour, so this would count down for an hour.
    `{"workoutId":"w1","setId":"s1","startedAt":${T0 + HOUR}}`,
  ])("reads the unusable value %j as none", async (value) => {
    kv.set("stopwatch", value);
    expect(await loadStopwatch(T0)).toBeNull();
  });

  it("reads one from before planned times, without a plan", async () => {
    kv.set("stopwatch", `{"workoutId":"w1","setId":"s1","startedAt":${T0}}`);
    expect((await loadStopwatch(T0))?.targetS).toBeNull();
  });

  it.each([
    ["", 600],
    [',"targetS":1200', 2400],
    [',"targetS":90,"askAtS":"soon"', 600],
  ])(
    "works out when to ask for one saved without it (%j)",
    async (rest, askAtS) => {
      kv.set(
        "stopwatch",
        `{"workoutId":"w1","setId":"s1","startedAt":${T0}${rest}}`,
      );
      expect((await loadStopwatch(T0))?.askAtS).toBe(askAtS);
    },
  );

  it("remembers that you kept going", async () => {
    const kept = keepGoing(sw, T0 + HOUR);
    await saveStopwatch(kept);
    expect(await loadStopwatch(T0 + HOUR)).toEqual(kept);
  });

  it("keeps the shape the app stores", async () => {
    const expected: Stopwatch = {
      workoutId: "w1",
      setId: "s1",
      startedAt: T0 + 5000,
      targetS: 90,
      askAtS: 600,
    };
    await saveStopwatch(sw);
    expect(JSON.parse(kv.get("stopwatch") ?? "")).toEqual(expected);
  });
});

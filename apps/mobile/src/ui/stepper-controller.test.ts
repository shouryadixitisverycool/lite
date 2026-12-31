import { gramsToUnit, unitToGrams } from "@lite/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createStepperController,
  MAX_GRAMS,
  type StepperHaptic,
  type StepperInputs,
  typedWeight,
} from "./stepper-controller";

function setup(start: number, inputs: Partial<StepperInputs> = {}) {
  const commits: number[] = [];
  const haptics: StepperHaptic[] = [];
  const values: number[] = [];
  const props: StepperInputs = {
    equipment: "barbell",
    unit: "kg",
    lastTimeGrams: null,
    onCommit: (g) => commits.push(g),
    ...inputs,
  };
  const ctl = createStepperController({
    initialGrams: start,
    inputs: () => props,
    haptic: (kind) => haptics.push(kind),
    onChange: (g) => values.push(g),
  });
  return { ctl, commits, haptics, values, props };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("holding a slot", () => {
  it("steps once at once, then repeats at 500 ms speeding up to 100 ms", () => {
    const { ctl, values } = setup(50_000);
    ctl.hold(2.5);
    expect(values).toEqual([52_500]);
    vi.advanceTimersByTime(499);
    expect(values).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(values).toEqual([52_500, 55_000]);
    vi.advanceTimersByTime(400);
    expect(values).toEqual([52_500, 55_000, 57_500]);
    // 320 + 256 + 205 + 164 + 131 + 105 + 100 + 100
    vi.advanceTimersByTime(1_381);
    expect(ctl.valueGrams).toBe(77_500);
  });

  it("restarts the schedule on a new slot and stops on the rest slot", () => {
    const { ctl, values } = setup(50_000);
    ctl.hold(2.5);
    vi.advanceTimersByTime(500);
    ctl.hold(5);
    expect(values).toEqual([52_500, 55_000, 60_000]);
    vi.advanceTimersByTime(499);
    expect(values).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(ctl.valueGrams).toBe(65_000);
    ctl.hold(0);
    vi.advanceTimersByTime(5_000);
    expect(ctl.valueGrams).toBe(65_000);
  });

  it("ignores moves within the same slot", () => {
    const { ctl, values } = setup(50_000);
    ctl.hold(2.5);
    vi.advanceTimersByTime(250);
    ctl.hold(2.5);
    vi.advanceTimersByTime(250);
    expect(values).toEqual([52_500, 55_000]);
  });

  it("stops at zero and the 1000 kg cap without extra haptics", () => {
    const { ctl, haptics } = setup(2_500);
    ctl.hold(-2.5);
    vi.advanceTimersByTime(1_000);
    expect(ctl.valueGrams).toBe(0);
    expect(haptics).toHaveLength(1);

    const top = setup(997_500);
    top.ctl.hold(5);
    vi.advanceTimersByTime(1_000);
    expect(top.ctl.valueGrams).toBe(1_000_000);
    expect(top.haptics).toHaveLength(1);
  });
});

describe("dragging through the small step to the big one", () => {
  // Steps are the barbell's in each unit. Pounds start at 135 lb.
  it.each([
    { unit: "kg", start: 50_000, small: 2.5, big: 5, end: 55_000 },
    { unit: "kg", start: 50_000, small: -2.5, big: -5, end: 45_000 },
    { unit: "lb", start: 61_235, small: 5, big: 10, end: 65_771 },
    { unit: "lb", start: 61_235, small: -5, big: -10, end: 56_699 },
  ] as const)("adds only $big $unit", ({ unit, start, small, big, end }) => {
    const { ctl, commits } = setup(start, { unit });
    ctl.hold(0);
    ctl.hold(small);
    vi.advanceTimersByTime(30);
    ctl.hold(big);
    vi.advanceTimersByTime(30);
    ctl.release();
    expect(commits).toEqual([end]);
  });

  it.each([
    { start: 1_000, small: -2.5, big: -5, end: 0 }, // both steps clamp
    { start: 3_000, small: -2.5, big: -5, end: 0 }, // only the big one does
    { start: 6_000, small: -2.5, big: -5, end: 1_000 }, // neither, but their sum would
    { start: 999_000, small: 2.5, big: 5, end: MAX_GRAMS },
    { start: 997_000, small: 2.5, big: 5, end: MAX_GRAMS },
    { start: 994_000, small: 2.5, big: 5, end: 999_000 },
  ])("clamps $start g by $big once", ({ start, small, big, end }) => {
    const { ctl, commits } = setup(start);
    ctl.hold(small);
    ctl.hold(big);
    ctl.release();
    expect(commits).toEqual([end]);
  });

  it("plays one haptic when both steps clamp to the same weight", () => {
    const { ctl, haptics } = setup(1_000);
    ctl.hold(-2.5);
    ctl.hold(-5);
    expect(haptics).toHaveLength(1);
  });

  it("adds the small step when the thumb slides back in from the big one", () => {
    const { ctl, commits } = setup(50_000);
    ctl.hold(5); // 55
    ctl.hold(2.5);
    ctl.release();
    expect(commits).toEqual([57_500]);
  });

  it("repeats the big step on the usual schedule", () => {
    const { ctl, values } = setup(50_000);
    ctl.hold(2.5);
    vi.advanceTimersByTime(30);
    ctl.hold(5);
    vi.advanceTimersByTime(499);
    expect(values).toEqual([52_500, 55_000]);
    vi.advanceTimersByTime(1);
    expect(ctl.valueGrams).toBe(60_000);
    vi.advanceTimersByTime(400);
    expect(ctl.valueGrams).toBe(65_000);
  });

  it("adds the whole big step when the drag crosses to the other side", () => {
    const { ctl, commits } = setup(50_000);
    ctl.hold(2.5); // 52.5
    ctl.hold(-5); // a fast drag can skip the slots between
    ctl.release();
    expect(commits).toEqual([47_500]);
  });
});

describe("release", () => {
  it("stops repeats and commits a changed weight exactly once", () => {
    const { ctl, commits } = setup(50_000);
    ctl.hold(2.5);
    vi.advanceTimersByTime(900);
    ctl.release();
    expect(commits).toEqual([57_500]);
    vi.advanceTimersByTime(5_000);
    expect(ctl.valueGrams).toBe(57_500);
    ctl.release();
    expect(commits).toEqual([57_500]);
  });

  it("commits nothing when the weight ends where it started", () => {
    const { ctl, commits } = setup(50_000);
    ctl.hold(2.5);
    ctl.hold(0);
    ctl.hold(-2.5);
    ctl.release();
    expect(commits).toEqual([]);
  });

  it("repeats again after a release and a new hold", () => {
    const { ctl, commits } = setup(50_000);
    ctl.hold(2.5);
    ctl.release();
    ctl.hold(2.5);
    ctl.release();
    expect(commits).toEqual([52_500, 55_000]);
  });
});

describe("dispose", () => {
  it("stops a running repeat without committing", () => {
    const { ctl, commits, values } = setup(50_000);
    ctl.hold(2.5);
    ctl.dispose();
    vi.advanceTimersByTime(5_000);
    expect(values).toEqual([52_500]);
    expect(commits).toEqual([]);
  });
});

describe("number pad", () => {
  it("confirms a typed weight that reaches last time", () => {
    expect(typedWeight(60_000, 50_000, 60_000, "kg")).toEqual({
      grams: 60_000,
      confirm: true,
    });
  });

  it("is no change when OK confirms the weight already shown", () => {
    expect(typedWeight(50_000, 50_000, null, "kg")).toBeNull();
  });

  it("stores other typed weights without a confirm", () => {
    expect(typedWeight(55_000, 50_000, 60_000, "kg")).toEqual({
      grams: 55_000,
      confirm: false,
    });
    expect(typedWeight(55_000, null, null, "kg")).toEqual({
      grams: 55_000,
      confirm: false,
    });
  });

  it("is no change when OK maps the shown pounds a gram off", () => {
    // 22.5 kg shows as 49.6 lb, which is 22498 g; 20 kg shows as 44.09 lb, 19999 g.
    for (const start of [22_500, 20_000]) {
      const typed = unitToGrams(gramsToUnit(start, "lb"), "lb");
      expect(typedWeight(typed, start, start, "lb")).toBeNull();
    }
  });

  it("confirms a typed weight that shows as last time's in pounds", () => {
    expect(typedWeight(102_058, 61_235, 102_058, "lb")?.confirm).toBe(true);
  });

  it("stores last time's exact grams for a typed weight that shows as it", () => {
    // Last time 22.5 kg shows as 49.6 lb, which maps back to 22498 g.
    expect(typedWeight(unitToGrams(49.6, "lb"), 20_000, 22_500, "lb")).toEqual({
      grams: 22_500,
      confirm: true,
    });
  });
});

describe("taps", () => {
  it("steps on each tap and commits once they stop", () => {
    const { ctl, values, commits } = setup(50_000);
    ctl.tap(2.5);
    vi.advanceTimersByTime(300);
    ctl.tap(5);
    // A re-read in between leaves the number alone.
    ctl.sync(50_000);
    expect(values).toEqual([52_500, 57_500]);
    vi.advanceTimersByTime(449);
    expect(commits).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(commits).toEqual([57_500]);
  });

  it("commits at once on a flush or an unmount, and only once", () => {
    const { ctl, commits } = setup(50_000);
    ctl.tap(2.5);
    ctl.flush();
    expect(commits).toEqual([52_500]);
    ctl.tap(2.5);
    ctl.dispose();
    vi.advanceTimersByTime(1000);
    expect(commits).toEqual([52_500, 55_000]);
  });

  it("saves a tap and the drag after it as one change", () => {
    const { ctl, commits } = setup(50_000);
    ctl.tap(2.5);
    ctl.hold(5);
    ctl.release();
    vi.advanceTimersByTime(1000);
    expect(commits).toEqual([57_500]);
  });
});

describe("a flush during the drag after a tap", () => {
  it("saves what's there without adding the held step again", () => {
    const { ctl, commits } = setup(50_000);
    ctl.tap(2.5);
    ctl.hold(5);
    ctl.flush();
    expect(commits).toEqual([57_500]);
    ctl.hold(5);
    ctl.release();
    expect(ctl.valueGrams).toBe(57_500);
    expect(commits).toEqual([57_500]);
  });

  it("drops what the finger adds after it if the stepper goes", () => {
    const { ctl, commits } = setup(50_000);
    ctl.tap(2.5);
    ctl.hold(5);
    ctl.flush();
    vi.advanceTimersByTime(550);
    expect(ctl.valueGrams).toBeGreaterThan(57_500);
    ctl.dispose();
    expect(commits).toEqual([57_500]);
  });
});

describe("accessibility steps", () => {
  it("commit each step at once", () => {
    const { ctl, commits } = setup(50_000);
    ctl.nudge(2.5);
    ctl.nudge(-2.5);
    expect(commits).toEqual([52_500, 50_000]);
  });
});

describe("sync", () => {
  it("leaves the number under the finger alone during a hold", () => {
    const { ctl, commits } = setup(60_000);
    ctl.hold(2.5); // 62.5
    ctl.release(); // commits 62.5, the save is in flight
    ctl.hold(2.5); // 65
    ctl.sync(62_500); // the first save's re-read lands
    expect(ctl.valueGrams).toBe(65_000);
    ctl.sync(100_000); // or a pull changes the row
    expect(ctl.valueGrams).toBe(65_000);
    vi.advanceTimersByTime(500); // the repeat keeps going from 65
    ctl.release();
    expect(commits).toEqual([62_500, 67_500]);
  });

  it("keeps the dragged weight while the thumb rests on the middle slot", () => {
    const { ctl, commits } = setup(60_000);
    ctl.hold(2.5);
    ctl.release(); // commits 62.5, the save is in flight
    ctl.hold(2.5); // 65
    ctl.hold(0); // back to the middle, finger still down
    ctl.sync(62_500); // the first save's re-read lands
    ctl.release();
    expect(commits).toEqual([62_500, 65_000]);
  });

  it("shows an outside change again once the drag ends", () => {
    const { ctl } = setup(60_000);
    ctl.hold(2.5);
    ctl.release();
    ctl.sync(70_000);
    expect(ctl.valueGrams).toBe(70_000);
  });

  it("doesn't report a weight it already shows", () => {
    // It runs on mount too, where a set without a weight comes in as 0.
    const { ctl, values } = setup(0);
    ctl.sync(0);
    expect(values).toEqual([]);
  });

  it("takes a new committed weight without echoing it back", () => {
    const { ctl, commits } = setup(50_000);
    ctl.sync(70_000);
    expect(ctl.valueGrams).toBe(70_000);
    ctl.release();
    expect(commits).toEqual([]);
  });
});

describe("haptics while stepping", () => {
  it("clicks on a plate pair and confirms on last time", () => {
    const { ctl, haptics } = setup(55_000, { lastTimeGrams: 62_500 });
    ctl.hold(2.5); // 57.5
    vi.advanceTimersByTime(500); // 60: a pair of 20s
    vi.advanceTimersByTime(400); // 62.5: last time
    expect(haptics).toEqual(["tick", "click", "confirm"]);
  });
});

describe("in pounds", () => {
  it("steps in pounds and commits whole grams", () => {
    // 135 lb
    const { ctl, commits, haptics } = setup(61_235, { unit: "lb" });
    ctl.hold(5);
    vi.advanceTimersByTime(500);
    ctl.release();
    // 145 lb
    expect(commits).toEqual([65_771]);
    expect(haptics).toEqual(["tick", "tick"]);
  });

  it("clicks on a 45 lb plate pair and confirms last time in pounds", () => {
    // 220 lb, last time 230 lb
    const { ctl, haptics } = setup(99_790, {
      unit: "lb",
      lastTimeGrams: 104_326,
    });
    ctl.hold(5); // 225: two 45s a side
    vi.advanceTimersByTime(500); // 230: last time
    expect(haptics).toEqual(["click", "confirm"]);
  });

  it("stops repeating a pound step once the unit turns to kg", () => {
    const { ctl, props, values } = setup(61_235, { unit: "lb" });
    ctl.hold(5); // 140 lb
    props.unit = "kg";
    vi.advanceTimersByTime(1_000);
    expect(values).toEqual([63_503]);
    ctl.hold(2.5); // the next move, in kg slots
    expect(ctl.valueGrams).toBe(66_003);
  });

  it("follows a unit change without a remount", () => {
    const { ctl, props, commits } = setup(60_000);
    props.unit = "lb";
    ctl.nudge(5); // 132.28 lb + 5
    expect(commits).toEqual([62_269]);
  });
});

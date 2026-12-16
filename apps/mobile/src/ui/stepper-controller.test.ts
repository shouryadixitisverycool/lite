import { gramsToUnit, unitToGrams } from "@lite/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createStepperController,
  type StepperHaptic,
  type StepperInputs,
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
  it("steps once at once, then repeats at 200 ms speeding up to 100 ms", () => {
    const { ctl, values } = setup(50_000);
    ctl.hold(2.5);
    expect(values).toEqual([52_500]);
    vi.advanceTimersByTime(199);
    expect(values).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(values).toEqual([52_500, 55_000]);
    vi.advanceTimersByTime(180);
    expect(values).toEqual([52_500, 55_000, 57_500]);
    // 160 + 140 + 120 + 100 + 100
    vi.advanceTimersByTime(620);
    expect(ctl.valueGrams).toBe(70_000);
  });

  it("restarts the schedule on a new slot and stops on the rest slot", () => {
    const { ctl, values } = setup(50_000);
    ctl.hold(2.5);
    vi.advanceTimersByTime(200);
    ctl.hold(5);
    expect(values).toEqual([52_500, 55_000, 60_000]);
    vi.advanceTimersByTime(199);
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
    vi.advanceTimersByTime(100);
    ctl.hold(2.5);
    vi.advanceTimersByTime(100);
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

describe("release", () => {
  it("stops repeats and commits a changed weight exactly once", () => {
    const { ctl, commits } = setup(50_000);
    ctl.hold(2.5);
    vi.advanceTimersByTime(380);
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
  it("commits a typed weight once and confirms when it reaches last time", () => {
    const { ctl, commits, haptics } = setup(50_000, { lastTimeGrams: 60_000 });
    ctl.enter(60_000);
    expect(commits).toEqual([60_000]);
    expect(haptics).toEqual(["confirm"]);
    ctl.enter(60_000);
    expect(commits).toEqual([60_000]);
    expect(haptics).toEqual(["confirm"]);
  });

  it("writes nothing when OK confirms the weight already shown", () => {
    const { ctl, commits, values } = setup(50_000);
    ctl.enter(50_000);
    expect(commits).toEqual([]);
    expect(values).toEqual([]);
  });

  it("plays nothing for other typed weights", () => {
    const { ctl, commits, haptics } = setup(50_000, { lastTimeGrams: 60_000 });
    ctl.enter(55_000);
    expect(commits).toEqual([55_000]);
    expect(haptics).toEqual([]);
  });

  it("reads last time at confirm, not at creation", () => {
    const { ctl, haptics, props } = setup(50_000);
    props.lastTimeGrams = 42_500;
    ctl.enter(42_500);
    expect(haptics).toEqual(["confirm"]);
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
    vi.advanceTimersByTime(200); // the repeat keeps going from 65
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
    vi.advanceTimersByTime(200); // 60: a pair of 20s
    vi.advanceTimersByTime(180); // 62.5: last time
    expect(haptics).toEqual(["tick", "click", "confirm"]);
  });
});

describe("in pounds", () => {
  it("steps in pounds and commits whole grams", () => {
    // 135 lb
    const { ctl, commits, haptics } = setup(61_235, { unit: "lb" });
    ctl.hold(5);
    vi.advanceTimersByTime(200);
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
    vi.advanceTimersByTime(200); // 230: last time
    expect(haptics).toEqual(["click", "confirm"]);
  });

  it("writes nothing when OK maps the shown pounds a gram off", () => {
    // 22.5 kg shows as 49.6 lb, which is 22498 g; 20 kg shows as 44.09 lb, 19999 g.
    for (const start of [22_500, 20_000]) {
      const { ctl, commits, haptics } = setup(start, {
        unit: "lb",
        lastTimeGrams: start,
      });
      ctl.enter(unitToGrams(gramsToUnit(start, "lb"), "lb"));
      expect(ctl.valueGrams).toBe(start);
      expect(commits).toEqual([]);
      expect(haptics).toEqual([]);
    }
  });

  it("confirms a typed weight that shows as last time's", () => {
    const { ctl, haptics } = setup(61_235, {
      unit: "lb",
      lastTimeGrams: 102_058,
    });
    ctl.enter(102_058);
    expect(haptics).toEqual(["confirm"]);
  });

  it("stores last time's exact grams for a typed weight that shows as it", () => {
    // Last time 22.5 kg shows as 49.6 lb, which maps back to 22498 g.
    const { ctl, commits, haptics } = setup(20_000, {
      unit: "lb",
      lastTimeGrams: 22_500,
    });
    ctl.enter(unitToGrams(49.6, "lb"));
    expect(commits).toEqual([22_500]);
    expect(haptics).toEqual(["confirm"]);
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

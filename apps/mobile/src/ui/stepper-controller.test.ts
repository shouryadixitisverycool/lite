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
    lastTimeGrams: null,
    onCommit: (g) => commits.push(g),
    ...inputs,
  };
  const ctl = createStepperController({
    initialGrams: start,
    inputs: () => props,
    haptic: (kind) => haptics.push(kind),
    onChange: (kg) => values.push(kg),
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
    expect(values).toEqual([52.5]);
    vi.advanceTimersByTime(199);
    expect(values).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(values).toEqual([52.5, 55]);
    vi.advanceTimersByTime(180);
    expect(values).toEqual([52.5, 55, 57.5]);
    // 160 + 140 + 120 + 100 + 100
    vi.advanceTimersByTime(620);
    expect(ctl.valueKg).toBe(70);
  });

  it("restarts the schedule on a new slot and stops on the rest slot", () => {
    const { ctl, values } = setup(50_000);
    ctl.hold(2.5);
    vi.advanceTimersByTime(200);
    ctl.hold(5);
    expect(values).toEqual([52.5, 55, 60]);
    vi.advanceTimersByTime(199);
    expect(values).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(ctl.valueKg).toBe(65);
    ctl.hold(0);
    vi.advanceTimersByTime(5_000);
    expect(ctl.valueKg).toBe(65);
  });

  it("ignores moves within the same slot", () => {
    const { ctl, values } = setup(50_000);
    ctl.hold(2.5);
    vi.advanceTimersByTime(100);
    ctl.hold(2.5);
    vi.advanceTimersByTime(100);
    expect(values).toEqual([52.5, 55]);
  });

  it("stops at zero and the 1000 kg cap without extra haptics", () => {
    const { ctl, haptics } = setup(2_500);
    ctl.hold(-2.5);
    vi.advanceTimersByTime(1_000);
    expect(ctl.valueKg).toBe(0);
    expect(haptics).toHaveLength(1);

    const top = setup(997_500);
    top.ctl.hold(5);
    vi.advanceTimersByTime(1_000);
    expect(top.ctl.valueKg).toBe(1000);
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
    expect(ctl.valueKg).toBe(57.5);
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
    expect(values).toEqual([52.5]);
    expect(commits).toEqual([]);
  });
});

describe("number pad", () => {
  it("commits a typed weight once and confirms when it reaches last time", () => {
    const { ctl, commits, haptics } = setup(50_000, { lastTimeGrams: 60_000 });
    ctl.enter(60);
    expect(commits).toEqual([60_000]);
    expect(haptics).toEqual(["confirm"]);
    ctl.enter(60);
    expect(commits).toEqual([60_000]);
    expect(haptics).toEqual(["confirm"]);
  });

  it("writes nothing when OK confirms the weight already shown", () => {
    const { ctl, commits, values } = setup(50_000);
    ctl.enter(50);
    expect(commits).toEqual([]);
    expect(values).toEqual([]);
  });

  it("plays nothing for other typed weights", () => {
    const { ctl, commits, haptics } = setup(50_000, { lastTimeGrams: 60_000 });
    ctl.enter(55);
    expect(commits).toEqual([55_000]);
    expect(haptics).toEqual([]);
  });

  it("reads last time at confirm, not at creation", () => {
    const { ctl, haptics, props } = setup(50_000);
    props.lastTimeGrams = 42_500;
    ctl.enter(42.5);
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
    expect(ctl.valueKg).toBe(65);
    ctl.sync(100_000); // or a pull changes the row
    expect(ctl.valueKg).toBe(65);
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
    expect(ctl.valueKg).toBe(70);
  });

  it("takes a new committed weight without echoing it back", () => {
    const { ctl, commits } = setup(50_000);
    ctl.sync(70_000);
    expect(ctl.valueKg).toBe(70);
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

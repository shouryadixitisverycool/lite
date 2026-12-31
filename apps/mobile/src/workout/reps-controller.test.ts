import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_REPS } from "./logic";
import { createRepsController, START_REPS } from "./reps-controller";

function setup(start: number | null, lastTime: number | null = null) {
  const commits: number[] = [];
  const haptics: string[] = [];
  const pulls: number[] = [];
  const changes: (number | null)[] = [];
  const ctl = createRepsController({
    reps: start,
    lastTime: () => lastTime,
    haptic: (kind) => haptics.push(kind),
    onChange: (n) => changes.push(n),
    onPull: (n) => pulls.push(n),
    onCommit: (n) => commits.push(n),
  });
  return { ctl, commits, haptics, pulls, changes };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a pull", () => {
  it("follows the finger out and back, and saves once when it lifts", () => {
    const { ctl, commits, haptics, pulls } = setup(8);
    for (const by of [1, 2, 3, 4, 3]) ctl.pull(by, 0);
    expect(ctl.reps).toBe(11);
    expect(pulls).toEqual([1, 2, 3, 4, 3]);
    expect(haptics).toEqual(Array(5).fill("tick"));
    expect(commits).toEqual([]);
    ctl.release();
    expect(commits).toEqual([11]);
  });

  it("saves nothing when it ends where it began", () => {
    const { ctl, commits } = setup(8);
    ctl.pull(1, 0);
    ctl.pull(0, 0);
    ctl.release();
    expect(commits).toEqual([]);
  });

  it("stops at 1 with one reject, and comes back by the finger's own way", () => {
    const { ctl, haptics, pulls } = setup(3);
    for (const by of [-2, -3, -4, -5]) ctl.pull(by, 0);
    expect(ctl.reps).toBe(1);
    expect(pulls.at(-1)).toBe(-2);
    expect(haptics).toEqual(["tick", "reject"]);
    ctl.pull(-1, 0);
    expect(ctl.reps).toBe(2);
  });

  it("goes on by itself at the edge of the screen until the finger comes back", () => {
    const { ctl } = setup(8);
    ctl.pull(5, 1);
    expect(ctl.reps).toBe(13);
    vi.advanceTimersByTime(3000);
    const there = ctl.reps ?? 0;
    expect(there).toBeGreaterThan(20);
    ctl.pull(4, 0);
    expect(ctl.reps).toBe(there - 1);
    vi.advanceTimersByTime(3000);
    expect(ctl.reps).toBe(there - 1);
  });

  it.each([
    [3, -1, 1, 2],
    [MAX_REPS - 2, 1, MAX_REPS, MAX_REPS - 1],
  ] as const)(
    "from %i, comes straight back from the limit it ran into at the edge",
    (start, end, limit, next) => {
      const { ctl, haptics } = setup(start);
      ctl.pull(end * 6, end);
      vi.advanceTimersByTime(5000);
      expect(ctl.reps).toBe(limit);
      expect(haptics.filter((h) => h === "reject")).toHaveLength(1);
      ctl.pull(end * 5, 0);
      expect(ctl.reps).toBe(next);
    },
  );

  it("puts the reps back when the system takes the finger", () => {
    const { ctl, commits, changes } = setup(8);
    ctl.pull(3, 1);
    ctl.cancel();
    vi.advanceTimersByTime(3000);
    expect(ctl.reps).toBe(8);
    expect(changes.at(-1)).toBe(8);
    expect(commits).toEqual([]);

    const none = setup(null);
    none.ctl.pull(2, 0);
    none.ctl.cancel();
    expect(none.ctl.reps).toBeNull();
    expect(none.changes).toEqual([10, null]);
  });

  it("isn't moved by a change from elsewhere", () => {
    const { ctl, commits } = setup(8);
    ctl.pull(2, 0);
    ctl.sync(5);
    expect(ctl.reps).toBe(10);
    ctl.release();
    expect(commits).toEqual([10]);
    ctl.sync(4);
    expect(ctl.reps).toBe(4);
  });

  it("saves the reps on screen when the set is ticked under it", () => {
    const { ctl, commits } = setup(8);
    ctl.pull(2, 0);
    ctl.flush();
    ctl.release();
    expect(commits).toEqual([10]);
  });
});

describe("a pull that's cut short", () => {
  it.each([8, null])(
    "keeps what a tick saved when the system then takes the finger, from %s",
    (start) => {
      const { ctl, commits, changes } = setup(start);
      ctl.pull(2, 0);
      ctl.flush();
      ctl.pull(3, 0);
      ctl.cancel();
      expect(commits).toEqual([10]);
      expect(ctl.reps).toBe(10);
      expect(changes.at(-1)).toBe(10);
    },
  );

  it("still saves a pull back to its start after a tick", () => {
    const { ctl, commits } = setup(8);
    ctl.pull(2, 0);
    ctl.flush();
    ctl.pull(0, 0);
    ctl.release();
    expect(commits).toEqual([10, 8]);
  });

  it.each([
    ["cancel", 2],
    ["cancel", 0],
    ["release", 0],
    ["dispose", 2],
  ] as const)("takes a change from elsewhere on %s at %i", (end, by) => {
    const { ctl, commits, changes } = setup(8);
    ctl.pull(1, 0);
    ctl.pull(by, 0);
    ctl.sync(5);
    ctl[end]();
    expect(commits).toEqual([]);
    expect(ctl.reps).toBe(5);
    expect(changes.at(-1)).toBe(5);
  });
});

describe("taps", () => {
  it("still save when the system takes the next touch", () => {
    const { ctl, commits } = setup(8);
    ctl.tap(1);
    ctl.cancel();
    vi.advanceTimersByTime(450);
    expect(commits).toEqual([9]);
  });

  it("save together once they stop", () => {
    const { ctl, commits } = setup(8);
    ctl.tap(1);
    vi.advanceTimersByTime(400);
    ctl.tap(1);
    vi.advanceTimersByTime(400);
    expect(commits).toEqual([]);
    vi.advanceTimersByTime(50);
    expect(commits).toEqual([10]);
  });

  it("save at once before a pull, a tick or the slider going away", () => {
    for (const end of ["pull", "flush", "dispose"] as const) {
      const { ctl, commits } = setup(8);
      ctl.tap(1);
      if (end === "pull") ctl.pull(1, 0);
      else ctl[end]();
      expect(commits).toEqual([9]);
    }
  });

  it("save at once when the app goes to the background, and a pull doesn't", () => {
    const { ctl, commits } = setup(8);
    ctl.tap(1);
    ctl.background();
    expect(commits).toEqual([9]);
    vi.advanceTimersByTime(500);
    ctl.pull(3, 0);
    ctl.background();
    ctl.cancel();
    expect(commits).toEqual([9]);
    expect(ctl.reps).toBe(9);
  });

  it("start at 8 without any reps, whichever way", () => {
    for (const by of [1, -1]) {
      const { ctl, commits } = setup(null);
      ctl.tap(by);
      ctl.flush();
      expect(commits).toEqual([START_REPS]);
    }
  });

  it("never go up from 0 for a minus", () => {
    const { ctl, haptics } = setup(0);
    ctl.tap(-1);
    expect(ctl.reps).toBe(0);
    expect(haptics).toEqual(["reject"]);
    ctl.tap(1);
    ctl.tap(-1);
    expect(ctl.reps).toBe(1);
  });

  it("confirm last time's reps", () => {
    const { ctl, haptics } = setup(8, 10);
    ctl.tap(1);
    ctl.tap(1);
    expect(haptics).toEqual(["tick", "confirm"]);
  });
});

it("saves each step with a screen reader at once", () => {
  const { ctl, commits } = setup(8);
  ctl.nudge(1);
  ctl.nudge(1);
  expect(commits).toEqual([9, 10]);
});

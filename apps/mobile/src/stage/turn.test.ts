import { describe, expect, it } from "vitest";
import { short, sideSeen, Turn, turnSeen } from "./turn";

const WHOLE = 2 * Math.PI;
/** Runs until it rests. How many seconds that took. */
const rest = (t: Turn, jump = false) => {
  let s = 0;
  while (t.step(1 / 60, jump)) {
    s += 1 / 60;
    if (s > 20) throw new Error("it never rests");
  }
  return s;
};

describe("a turn by hand", () => {
  it("stays exactly where you leave it", () => {
    for (const yaw of [0.1, 0.8, 2, 3.5, -5]) {
      const t = new Turn();
      t.by(yaw, 0.2);
      t.let(0, 0);
      expect(rest(t)).toBe(0);
      expect([t.yaw, t.tilt]).toEqual([yaw, 0.2]);
    }
  });

  it("glides a little after a fast drag, and less than a whole turn at most", () => {
    const t = new Turn();
    t.by(1, 0);
    t.let(3, 0);
    expect(rest(t)).toBeLessThan(2);
    expect(t.yaw).toBeGreaterThan(1.3);
    const hard = new Turn();
    hard.by(0.01, 0);
    hard.let(500, 0);
    rest(hard);
    expect(hard.yaw).toBeLessThan(WHOLE);
  });

  it("glides just as far on a slow phone", () => {
    const far = (dt: number) => {
      const t = new Turn();
      t.by(0.1, 0);
      t.let(4, 0);
      while (t.step(dt, false));
      return t.yaw;
    };
    expect(far(0.2)).toBeCloseTo(far(0.016), 1);
  });

  it("goes all the way around, but never past its highest and lowest", () => {
    const t = new Turn();
    t.limit(-0.5, 1.1);
    for (let i = 0; i < 100; i++) t.by(0.2, 0.1);
    expect(t.yaw).toBeCloseTo(20);
    expect(t.tilt).toBe(1.1);
    t.let(0, 9);
    // It rests there at once, instead of drawing the same picture again.
    expect(rest(t)).toBeLessThan(0.05);
    expect(t.tilt).toBe(1.1);
    for (let i = 0; i < 100; i++) t.by(0, -0.1);
    expect(t.tilt).toBe(-0.5);
  });

  it("eases back to the start the short way round", () => {
    const t = new Turn();
    t.by(WHOLE + 0.4, 0.3);
    t.home();
    expect(t.touched).toBe(false);
    let most = 0;
    while (t.step(1 / 60, false)) most = Math.max(most, Math.abs(t.yaw));
    expect(most).toBeLessThan(0.41);
    expect(t.still).toBe(true);
  });

  it("goes on easing back under a finger that rests, and follows one that moves", () => {
    const t = new Turn();
    t.by(1, 0);
    t.home();
    t.step(1 / 60, false);
    t.stop();
    expect(t.step(1 / 60, false)).toBe(true);
    t.by(0.5, 0);
    const { yaw } = t;
    expect(t.step(1 / 60, false)).toBe(false);
    expect(t.yaw).toBe(yaw);
  });

  it("turns without a glide or an ease when motion is reduced", () => {
    const t = new Turn();
    t.by(1, 0);
    t.let(5, 0);
    expect(rest(t, true)).toBe(0);
    expect(t.yaw).toBe(1);
    t.home();
    expect(t.step(1 / 60, true)).toBe(false);
    expect(t.still).toBe(true);
  });

  it("says what you see", () => {
    expect(short(WHOLE + 1)).toBeCloseTo(1);
    expect(sideSeen(0, 0.1)).toBe("front");
    expect(sideSeen(Math.PI, 0.1)).toBe("back");
    expect(sideSeen(Math.PI / 2, 0.8)).toBe("right, from above");
    expect(sideSeen(-Math.PI / 2, -0.4)).toBe("left, from below");
    expect(turnSeen(0, 0)).toBe("start angle");
    expect(turnSeen(Math.PI / 4, 0.5)).toBe("turned 45° right, from above");
    expect(turnSeen(0, -0.5)).toBe("from below");
  });
});

import { describe, expect, it } from "vitest";
import { restSecondsAfter, restState, startRest } from "./index.ts";

const t0 = Date.UTC(2026, 11, 16, 20, 0, 0);
const at = (s: number) => t0 + s * 1000;

describe("restState", () => {
  // 90 s of rest: resting until 1:30, ready until 3:00 (LiftLog's medium rest is 90 to 180 s), then over.
  const timer = startRest(t0, 90);

  it("counts down while resting", () => {
    expect(restState(timer, at(0))).toEqual({
      phase: "resting",
      label: "1:30",
    });
    expect(restState(timer, at(29.4))).toEqual({
      phase: "resting",
      label: "1:01",
    });
  });

  it("turns ready when the rest is up and counts down to the end of the window", () => {
    expect(restState(timer, at(90))).toEqual({ phase: "ready", label: "1:30" });
    expect(restState(timer, at(170))).toEqual({
      phase: "ready",
      label: "0:10",
    });
  });

  it("is over after the window and counts up", () => {
    expect(restState(timer, at(180))).toEqual({
      phase: "over",
      label: "+0:00",
    });
    expect(restState(timer, at(192))).toEqual({
      phase: "over",
      label: "+0:12",
    });
    expect(restState(timer, at(180 + 61 * 60))).toEqual({
      phase: "over",
      label: "+61:00",
    });
  });
});

describe("restState counting up", () => {
  const timer = startRest(t0, 90);
  const up = (s: number, t = timer) => restState(t, at(s), "up");

  it("shows the time since the set in every phase, from one start", () => {
    expect(up(0)).toEqual({ phase: "resting", label: "0:00" });
    expect(up(89.9)).toEqual({ phase: "resting", label: "1:29" });
    expect(up(90)).toEqual({ phase: "ready", label: "1:30" });
    expect(up(179.9)).toEqual({ phase: "ready", label: "2:59" });
    expect(up(180)).toEqual({ phase: "over", label: "3:00" });
    expect(up(61 * 60)).toEqual({ phase: "over", label: "61:00" });
  });

  it("keeps the elapsed time when the end moves", () => {
    const longer = { ...timer, endsAt: timer.endsAt + 15_000 };
    const shorter = { ...timer, endsAt: timer.endsAt - 15_000 };
    expect(up(80, longer)).toEqual({ phase: "resting", label: "1:20" });
    expect(up(95, longer)).toEqual({ phase: "resting", label: "1:35" });
    expect(up(80, shorter)).toEqual({ phase: "ready", label: "1:20" });
  });

  it("shows 0:00 when the phone's clock moves back past the start", () => {
    expect(up(-5)).toEqual({ phase: "resting", label: "0:00" });
  });
});

describe("restSecondsAfter", () => {
  it("uses the entry's rest, or 90 s when it has none", () => {
    expect(restSecondsAfter(["normal", "normal"], 0, 120)).toBe(120);
    expect(restSecondsAfter(["normal", "normal"], 0, null)).toBe(90);
    expect(restSecondsAfter(["normal", "normal"], 0, null, 135)).toBe(135);
    expect(restSecondsAfter(["normal", "normal"], 0, 120, 135)).toBe(120);
  });

  it("rests after the last set too, before the next exercise", () => {
    expect(restSecondsAfter(["normal"], 0, 60)).toBe(60);
  });

  it("treats a rest of 0 s as no rest", () => {
    expect(restSecondsAfter(["normal", "normal"], 0, 0)).toBeNull();
  });

  it("skips the rest after a warm-up", () => {
    expect(restSecondsAfter(["warmup", "normal"], 0, 120)).toBeNull();
  });

  it("skips the rest before a drop set, and rests after the last drop", () => {
    expect(restSecondsAfter(["normal", "drop", "drop"], 0, 120)).toBeNull();
    expect(restSecondsAfter(["normal", "drop", "drop"], 1, 120)).toBeNull();
    expect(restSecondsAfter(["normal", "drop", "drop"], 2, 120)).toBe(120);
  });

  it("rests before a drop set while the other side is still to do", () => {
    const rest = (sideOpen: boolean) =>
      restSecondsAfter(["normal", "drop"], 0, 120, undefined, sideOpen);
    expect(rest(true)).toBe(120);
    expect(rest(false)).toBeNull();
  });
});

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

describe("restSecondsAfter", () => {
  it("uses the entry's rest, or 90 s when it has none", () => {
    expect(restSecondsAfter(["normal", "normal"], 0, 120)).toBe(120);
    expect(restSecondsAfter(["normal", "normal"], 0, null)).toBe(90);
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
});

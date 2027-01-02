import type { GroupRecap, Uuid } from "@lite/core";
import { describe, expect, it } from "vitest";
import type { Room } from "../stage/people";
import { frameOf, photoOf, spotsOf, tapOf } from "./photo";

const crowd = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    owner: { userId: `p${i}` },
  })) as unknown as GroupRecap["members"];
const ME = "p1" as Uuid;

describe("the photo", () => {
  it.each([2, 3, 4, 5, 8])(
    "gives %i people a place each, you in front",
    (n) => {
      const spots = spotsOf(crowd(n), ME);
      const all = [...spots.values()];
      expect(new Set(all.map((s) => `${s.x} ${s.lift}`)).size).toBe(n);
      const mine = spots.get(ME);
      expect(mine?.lift).toBe(0);
      const front = all.filter((s) => s.lift === 0);
      expect(Math.abs(mine?.x ?? 9)).toBe(
        Math.min(...front.map((s) => Math.abs(s.x))),
      );
    },
  );

  it("has room for everyone, and for a raised row from five on", () => {
    const four = frameOf(spotsOf(crowd(4), ME));
    const five = frameOf(spotsOf(crowd(5), ME));
    expect(four.width).toBeGreaterThan(four.across * 2 + 1);
    expect(five.height).toBeGreaterThan(four.height);
    expect(five.middle).toBeGreaterThan(four.middle);
  });
});

it("takes a tap on the back row's chests, and never on a front one's head", () => {
  for (const n of [5, 6, 7, 8]) {
    const spots = spotsOf(crowd(n), ME);
    const all = [...spots.values()];
    const front = all.filter((s) => s.lift === 0);
    for (const spot of all.filter((s) => s.lift > 0)) {
      const tap = tapOf(spots, spot, false);
      const heads = front.filter(
        (s) => Math.abs(s.x - tap.x) < tap.width / 2 + 0.09,
      );
      // Their own chest is at about 1.3 over what they stand on.
      if (heads.length === 0) expect(tap.from).toBeLessThan(spot.lift + 1.3);
      else expect(tap.from).toBeGreaterThanOrEqual(1.85);
    }
  }
  const five = spotsOf(crowd(5), ME);
  const back = [...five.values()].find((s) => s.lift > 0);
  if (!back) throw new Error("nobody in the back row");
  expect(tapOf(five, back, false).from).toBe(1.5);
  expect(tapOf(five, back, true).from).toBe(0);
});

it("brings someone from the back row to the front, and nobody else", () => {
  const members = crowd(5).map((m) => ({
    ...m,
    recap: { muscles: [] },
  })) as unknown as GroupRecap["members"];
  const spots = spotsOf(members, ME);
  const who = members.find((m) => (spots.get(m.owner.userId)?.lift ?? 0) > 0)
    ?.owner.userId as Uuid;
  const scene = (picked: Uuid | null) =>
    photoOf(members, ME, spots, {} as Room, { top: 0, bottom: 0 }, picked);
  const out = scene(who).figures.find((f) => f.id === who);
  expect(out).toMatchObject({ lift: 0, ring: { tone: "ink" } });
  const others = (s: ReturnType<typeof scene>) =>
    s.figures.filter((f) => f.id !== who);
  expect(others(scene(who))).toEqual(others(scene(null)));
  for (const f of others(scene(who)))
    expect(out?.at[1]).toBeGreaterThan(f.at[1]);
});

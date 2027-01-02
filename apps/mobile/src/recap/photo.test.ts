import type { GroupRecap, Uuid } from "@lite/core";
import { describe, expect, it } from "vitest";
import type { Room } from "../stage/people";
import { frameOf, photoOf, spotsOf } from "./photo";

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

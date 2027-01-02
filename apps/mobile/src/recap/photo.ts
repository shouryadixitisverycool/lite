// Everyone on one floor, as for a photo, each lit by their own month.
import type { GroupRecap, Uuid } from "@lite/core";
import type { Scene } from "../stage/engine";
import { bestSide } from "../stage/heat";
import { castCrew, type Room } from "../stage/people";
import { figureSpec, standing } from "../stage/person-figure";
import { heatOfRecap } from "./logic";

export interface Spot {
  x: number;
  z: number;
  lift: number;
}

/** Where everyone stands for the photo: one row up to four, then two. */
function places(n: number): { x: number; z: number; lift: number }[] {
  const front = n <= 4 ? n : Math.ceil(n / 2);
  const gap = n <= 3 ? 0.78 : 0.7;
  const row = (count: number, z: number, lift: number) =>
    Array.from({ length: count }, (_, i) => ({
      x: (i - (count - 1) / 2) * gap,
      // A little curve, so nobody stands in a line.
      z: z + 0.1 * Math.abs(i - (count - 1) / 2),
      lift,
    }));
  return [...row(front, 0.3, 0), ...row(n - front, -0.55, 0.42)];
}

/** You're in the middle of the front. */
export function spotsOf(
  members: GroupRecap["members"],
  selfId: Uuid,
): Map<Uuid, Spot> {
  const all = places(members.length).sort(
    (a, b) => a.lift - b.lift || Math.abs(a.x) - Math.abs(b.x),
  );
  const order = [
    ...members.filter((m) => m.owner.userId === selfId),
    ...members.filter((m) => m.owner.userId !== selfId),
  ];
  return new Map(order.map((m, i) => [m.owner.userId, all[i] as Spot]));
}

/** The metres the photo takes. */
export function frameOf(spots: ReadonlyMap<Uuid, Spot>) {
  const across = Math.max(...[...spots.values()].map((s) => Math.abs(s.x)));
  const rows = [...spots.values()].some((s) => s.lift > 0);
  return {
    across,
    width: across * 2 + 1.3,
    height: rows ? 2.5 : 2.05,
    /** How high the camera looks. */
    middle: rows ? 1.12 : 0.93,
  };
}

/** Where a tap is for someone, in metres from the middle and up from the floor. */
export function tapOf(
  spots: ReadonlyMap<Uuid, Spot>,
  spot: Spot,
  out: boolean,
) {
  // Whoever stepped forward is where photoOf puts them.
  if (out || spot.lift === 0)
    return { x: out ? spot.x * 0.8 : spot.x, width: 0.62, from: 0, to: 1.85 };
  const to = spot.lift + 2.05;
  const behind = [...spots.values()].some(
    (s) => s.lift === 0 && Math.abs(s.x - spot.x) < 0.2,
  );
  // Behind a head only what's above it, and between two heads down to the shoulders.
  return behind
    ? { x: spot.x, width: 0.62, from: 1.85, to }
    : { x: spot.x, width: 0.5, from: 1.5, to };
}

/** `who` has stepped forward, with a ring around their feet. */
export function photoOf(
  members: GroupRecap["members"],
  selfId: Uuid,
  spots: ReadonlyMap<Uuid, Spot>,
  room: Room,
  inset: { top: number; bottom: number },
  who: Uuid | null = null,
): Scene {
  const cast = castCrew(
    selfId,
    members.map((m) => m.owner.userId),
  );
  const { across, width, height, middle } = frameOf(spots);
  return {
    room,
    subject: [...spots.keys()].join(" "),
    figures: members.flatMap((m) => {
      const id = m.owner.userId;
      const person = cast.get(id);
      const spot = spots.get(id);
      if (!person || !spot) return [];
      const out = id === who;
      const heat = heatOfRecap(m.recap);
      return [
        {
          ...figureSpec(standing(heat), false),
          id,
          person,
          // In front of everyone, from the back row too, and in from the edge.
          at: out
            ? ([spot.x * 0.8, 0.7] as const)
            : ([spot.x, spot.z] as const),
          yaw: (bestSide(heat) === "back" && out ? Math.PI : 0) - spot.x * 0.22,
          lift: out ? 0 : spot.lift,
          ring: out ? { progress: 1, tone: "ink" as const } : null,
        },
      ];
    }),
    camera: { at: [0, middle, 0], height, width, pitch: 0.12 },
    inset,
    floor: { radius: across + 0.9 },
  };
}

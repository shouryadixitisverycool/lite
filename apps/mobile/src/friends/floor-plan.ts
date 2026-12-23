// Who stands on the friends screen, and where. Pure, so vitest runs it in Node.
import type { FriendOverview } from "@lite/core";
import type { CameraSpec } from "../stage/engine";
import { isLow, moveOf } from "../stage/moves";
import type { PersonFigure } from "../stage/person-figure";

/** More people than this and nobody can be told apart on a phone. */
const MOST = 4;
/** Room for "+1" at the end, in pixels. */
export const MORE_WIDTH = 36;
/** Metres in view below the feet, for the ring, and above the highest move. */
const BELOW = 0.19;
const ABOVE = 0.09;
const STANDING = 1.95;
/** Metres from end to end of the bar in someone's hands, and a little air. */
const BAR = 1.9;
/** The same from the side: big plates, and the bar held out in front. */
const PLATES = 0.76;
/** How far a few people may spread out, or two would stand in opposite corners. */
const LOOSE = 1.25;
const TOP = 4;
const BOTTOM = 6;

/** Whoever is training comes first, then whoever trained last. The rest are a number. */
export function inOrder(friends: readonly FriendOverview[]): {
  shown: FriendOverview[];
  more: number;
} {
  const when = ({ activity }: FriendOverview) =>
    activity.kind === "none" ? 0 : Date.parse(activity.workout.startedAt) || 0;
  const live = (f: FriendOverview) =>
    Number(f.activity.kind === "training_now");
  const all = [...friends].sort(
    (a, b) => live(b) - live(a) || when(b) - when(a),
  );
  return { shown: all.slice(0, MOST), more: Math.max(0, all.length - MOST) };
}

type Doing = Pick<PersonFigure, "move" | "tool">;

/** Metres of floor. Lying down or reaching out takes more than standing, and so does a bar. */
export function roomFor({ move, tool }: Doing): number {
  if (isLow(move)) return 1.9;
  if (move === "idle") return 0.8;
  const { wide = 1.2, yaw } = moveOf(move);
  const bar = BAR * Math.abs(Math.cos(yaw)) + PLATES * Math.abs(Math.sin(yaw));
  return Math.max(wide, tool === "bar" ? bar : 0);
}

/**
 * A column for each person, as wide in pixels as the figure in it, so names and
 * taps line up with the 3D without following it. `free` is the width they get,
 * from the left edge.
 */
export function floorOf(
  people: readonly Doing[],
  free: number,
  height: number,
  /** Kept clear on the right. */
  right = 0,
) {
  const metres = people.map(roomFor);
  const wide = Math.max(
    0.1,
    metres.reduce((a, b) => a + b, 0),
  );
  const tall = height - TOP - BOTTOM;
  const highest = Math.max(
    STANDING,
    ...people.map((p) => moveOf(p.move).tall ?? STANDING),
  );
  /** Pixels a metre. */
  const scale = Math.min(free / wide, tall / (highest + BELOW + ABOVE));
  const group = Math.min(free, wide * scale * LOOSE);
  let left = -group / 2;
  const spots = metres.map((m) => {
    const width = (group * m) / wide;
    left += width;
    return { width, x: (left - width / 2) / scale };
  });
  const camera: CameraSpec = {
    // Feet stay just above the names, however far away everyone is.
    at: [0, tall / scale / 2 - BELOW, 0],
    height: tall / scale,
    width: free / scale,
  };
  return { spots, camera, inset: { top: TOP, bottom: BOTTOM, right } };
}

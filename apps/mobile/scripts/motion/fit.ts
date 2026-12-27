// Fits a movement to one of our bodies: the bar clears the skin, plates reach
// the floor, the bar touches the chest and the arms keep their length. The
// phone only plays the result back.
import { type Pose, solveRig } from "../../src/stage/body";
import { type Figure, JOINTS } from "../../src/stage/body/figure-data";
import { transform, type Vec3, v3 } from "../../src/stage/math";
import { FIT, type Motion } from "../../src/stage/motion/format";
import { BENCH, PULLUP_BAR, solvePose } from "../../src/stage/motion/play";
import type { Clip } from "./clip";
import { insideOf, jointsOf, type Part, type Skin, skinOf } from "./skin";

/** Radius of the bar `held.ts` draws, and of the pull-up bar. */
export const BAR = 0.014;
export const HIGH_BAR = 0.016;
/** Radius of a 20 kg plate. */
export const PLATE = 0.225;
/** How deep a back or a chest gives way, in metres. */
const SOFT = 0.004;
/** The same for buttocks and thighs on a bench. As deep as in the drawn bench press. */
const SEAT = 0.011;
const GAP = 0.003;

const SOLID = new Set<Part>(["trunk", "blade", "leg", "foot"]);
type Hands = Pick<Motion, "stand" | "hands">;

/** The furthest skin along `axis` (1 = y, 2 = z) and `way`, where a bar along x at `at` on the other axis passes. */
function edge(skin: Skin, axis: 1 | 2, way: 1 | -1, at: number, r: number) {
  const other = axis === 1 ? 2 : 1;
  let far = -Infinity;
  for (let i = 0; i < skin.count; i++) {
    if (!SOLID.has(skin.parts[i] as Part)) continue;
    const off = Math.abs((skin.at[i * 3 + other] as number) - at);
    if (off > r + 0.004) continue;
    // A round bar only reaches out as far as it is wide at that height.
    const round = Math.sqrt(Math.max(0, r * r - off * off));
    far = Math.max(far, way * (skin.at[i * 3 + axis] as number) + round);
  }
  return far * way;
}

/** Spreads a push over the moments around it, so nothing jerks, and never makes it smaller. */
function ease(push: readonly number[]): number[] {
  const n = push.length;
  const w = Math.max(2, Math.round(n / 12));
  const get = (a: readonly number[], i: number) =>
    a[((i % n) + n) % n] as number;
  const wide = push.map((_, i) =>
    Math.max(
      ...Array.from({ length: w * 2 + 1 }, (_, k) => get(push, i + k - w)),
    ),
  );
  const bell = Array.from(
    { length: w * 2 + 1 },
    (_, k) => 1 + Math.cos(((k - w) / (w + 1)) * Math.PI),
  );
  const sum = bell.reduce((a, b) => a + b);
  return wide.map(
    (_, i) => bell.reduce((a, b, k) => a + b * get(wide, i + k - w), 0) / sum,
  );
}

/**
 * Where the hand ends up when the arm points the way theirs does, and how long
 * that makes the arm. The collarbone lifts with the arm, so this looks again
 * from where the shoulder went.
 */
function arm(
  hands: Hands,
  figure: Figure,
  row: Float32Array,
  back = 0.12,
  tilt = 0,
) {
  const fit = Float32Array.of(0, 0, 0, tilt, back);
  const free = { ...hands, hands: "free" } as const;
  // A body that hangs is held by its hands, so its hips can start anywhere.
  if (hands.stand === "bar") fit.fill(0);
  const p = solvePose(free, figure, row, fit);
  const rest = v3.sub([p.hlx, p.hly, p.hlz], still(p, figure));
  let shoulder: Vec3 = [0, 0, 0];
  for (let i = 0; i < 4; i++) {
    shoulder = shoulderOf(p, figure);
    [p.hlx, p.hly, p.hlz] = v3.add(shoulder, rest);
    [p.hrx, p.hry, p.hrz] = [-p.hlx, p.hly, p.hlz];
  }
  const { upper, lower } = lengths(figure);
  const long = Math.min(v3.len(rest), upper + lower + 0.085);
  return { hand: v3.add(shoulder, v3.scale(v3.norm(rest), long)), long };
}
const lengths = (figure: Figure) => {
  const j = (n: string) => JOINTS[figure][n] as Vec3;
  return {
    upper: v3.len(v3.sub(j("elbow"), j("shoulder"))),
    lower: v3.len(v3.sub(j("wrist"), j("elbow"))),
  };
};
const shoulderOf = (p: Pose, figure: Figure) =>
  jointsOf(solveRig(p, figure), figure, 1).shoulder;
/** The shoulder before the collarbone moves, which is what `solvePose` counts from. */
function still(p: Pose, figure: Figure): Vec3 {
  const chest = solveRig(p, figure).skin[2] as Float32Array;
  return transform(chest, JOINTS[figure].shoulder as Vec3);
}

/** Skin of the hands and forearms inside the trunk or the legs, over a rep. */
function armsHit(poses: readonly Pose[], figure: Figure): number {
  let hits = 0;
  poses.forEach((p, i) => {
    if (i % 4 !== 0) return;
    const skin = skinOf(p, figure);
    const inside = insideOf(skin, SOLID);
    for (let v = 0; v < skin.count; v += 5) {
      const part = skin.parts[v] as Part;
      if (part !== "hand" && part !== "fore") continue;
      if (inside(...([0, 1, 2].map((k) => skin.at[v * 3 + k]) as Vec3))) hits++;
    }
  });
  return hits;
}

/** How far out a dumbbell in the left hand has to go to clear the body. */
export function bellOut(skin: Skin): number {
  const { handL: at, gripL: along } = skin.rig;
  let most = 0;
  for (let v = 0; v < skin.count; v++) {
    if (!SOLID.has(skin.parts[v] as Part)) continue;
    const p = [0, 1, 2].map((k) => skin.at[v * 3 + k]) as Vec3;
    // Steps the bell sideways until this bit of skin is out of it.
    for (let out = most; out < 0.12; out += 0.002) {
      const d = v3.sub(p, [at[0] + out, at[1], at[2]]);
      const x = Math.abs(v3.dot(d, along));
      const r = Math.sqrt(Math.max(0, v3.dot(d, d) - x * x));
      // A little air, since the phone plays fewer moments than this looks at.
      if (x < BELL.from - GAP || x > BELL.to + GAP || r > BELL.r + GAP) break;
      most = out + 0.002;
    }
  }
  return most;
}
/** The heads `iron/models.ts` draws for a 10 kg dumbbell: how far along the handle, and how thick. */
export const BELL = { from: 0.06, r: 0.0575, to: 0.06 + 0.0575 * 1.4 };

/** Tries the same grip a little wider until the arms clear the body. */
export function fitForm(...all: Parameters<typeof fitAt>): Float32Array[] {
  const [hands, figure, rows, good, clip, form, wants] = all;
  if (hands.hands === "free" || hands.hands === "fixed") return fitAt(...all);
  let best: Float32Array[] = [];
  let least = Infinity;
  for (let wider = 0; wider <= 0.08 && least > 0; wider += 0.016) {
    const fits = fitAt(hands, figure, rows, good, clip, form, {
      ...wants,
      wider,
    });
    const hits = armsHit(
      fits.map((f, i) => solvePose(hands, figure, rows[i] as Float32Array, f)),
      figure,
    );
    if (hits < least) {
      least = hits;
      best = fits;
    }
  }
  return best;
}

export interface FitWants {
  /** The bar's lowest point: plates on the floor or the bar on the chest. */
  touch?: "floor" | "chest";
  /** Metres each hand moves out from where theirs is. */
  wider?: number;
}

function fitAt(
  hands: Hands,
  figure: Figure,
  rows: readonly Float32Array[],
  /** The form that shows how low and high the bar goes. */
  good: readonly Float32Array[],
  clip: Clip,
  form: string,
  wants: FitWants,
): Float32Array[] {
  const n = rows.length;
  const row = (i: number) => rows[i] as Float32Array;
  const pose = (i: number, f: Float32Array) =>
    solvePose(hands, figure, row(i), f);
  const source = clip.paths[form] as NonNullable<Clip["paths"][string]>;
  const shoulders = (JOINTS[figure].shoulder?.[0] as number) / 0.193;
  const grip =
    (source[0]?.side(1).grip[0] as number) * shoulders + (wants.wider ?? 0);
  const fits = rows.map(() => new Float32Array(FIT));

  // Sinks the back into the pad a little, by its lowest skin over the pad at that moment.
  const lying = (r: Float32Array, tilt: number) => {
    const f = Float32Array.of(0, 0, 0, tilt, 0.12);
    return skinOf(solvePose({ ...hands, hands: "free" }, figure, r, f), figure);
  };
  const backOf = (r: Float32Array, tilt: number) =>
    hands.stand === "bench"
      ? 0.12 - (lowest(lying(r, tilt), BACK) - BENCH.top) - SOFT
      : 0;
  // One tilt for the whole rep that brings the hips up until they rest on the pad.
  const tiltOf = (all: readonly Float32Array[]) => {
    if (hands.stand !== "bench") return 0;
    for (let tilt = 0; tilt > -0.2; tilt -= 0.005) {
      const deep = all.some((r, i) => {
        if (i % 6 !== 0) return false;
        const skin = lying(r, tilt);
        return lowest(skin, BACK) - (SEAT - SOFT) > lowest(skin, SEATED);
      });
      if (!deep) return tilt;
    }
    throw new Error(`${form} sinks into the bench`);
  };
  const tilt = tiltOf(rows);
  const goodTilt = tiltOf(good);
  fits.forEach((f, i) => {
    f[3] = tilt;
    f[4] = backOf(row(i), tilt);
  });

  if (hands.hands === "shoulders") {
    // One place on the back for the whole rep, clear of the skin at every moment.
    const y = (JOINTS[figure].shoulder?.[1] as number) + 0.048;
    let z = -0.126;
    for (let round = 0; round < 3; round++) {
      let deepest = -Infinity;
      for (let i = 0; i < n; i += 2) {
        // Measured with the chest upright, where behind is behind.
        const up = Float32Array.from(row(i));
        up[0] = -(up[3] as number);
        const p = solvePose(
          hands,
          figure,
          up,
          Float32Array.of(grip, y, z, 0, 0),
        );
        deepest = Math.max(
          deepest,
          p.hlz - edge(skinOf(p, figure), 2, -1, p.hly, BAR),
        );
      }
      z -= deepest - SOFT;
    }
    // The back bulges when it leans, so the deepest moment of the real rep decides.
    for (let round = 0; round < 3; round++) {
      let near = Infinity;
      for (let i = 0; i < n; i += 2) {
        const p = pose(i, Float32Array.of(grip, y, z, 0, 0));
        const skin = skinOf(p, figure);
        for (let v = 0; v < skin.count; v++) {
          if (!SOLID.has(skin.parts[v] as Part)) continue;
          near = Math.min(
            near,
            Math.hypot(
              (skin.at[v * 3 + 1] as number) - p.hly,
              (skin.at[v * 3 + 2] as number) - p.hlz,
            ),
          );
        }
      }
      z -= Math.max(0, BAR - near - SOFT);
    }
    return fits.map(() => Float32Array.of(grip, y, z, 0, 0));
  }

  if (hands.hands === "fixed") {
    const raw = rows.map((r) => {
      const { hand } = arm(hands, figure, r);
      return [PULLUP_BAR.y - hand[1], PULLUP_BAR.z - hand[2]] as const;
    });
    let push = raw.map(() => 0);
    const write = () =>
      fits.forEach((f, i) => {
        const [y, z] = raw[i] as readonly [number, number];
        f.set([grip, y, z - (push[i] as number), 0, 0]);
      });
    write();
    for (let round = 0; round < 3; round++) {
      const more = fits.map((f, i) => {
        const front = edge(
          skinOf(pose(i, f), figure),
          2,
          1,
          PULLUP_BAR.y,
          HIGH_BAR,
        );
        return Math.max(0, front + GAP - PULLUP_BAR.z);
      });
      push = ease(push.map((p, i) => p + (more[i] as number)));
      if (more.every((m) => m < 0.001)) break;
      write();
    }
    return fits;
  }

  if (hands.hands === "free") {
    let push = rows.map(() => 0);
    for (let round = 0; round < 4; round++) {
      const more = fits.map((f, i) => bellOut(skinOf(pose(i, f), figure)));
      if (more.every((m) => m < 0.002)) break;
      push = ease(push.map((p, i) => p + (more[i] as number)));
      fits.forEach((f, i) => {
        f[0] = push[i] as number;
        // Out to the side an arm that hangs straight is too short, so the hand comes up.
        for (let k = 0; k < 4; k++) {
          const p = pose(i, f);
          const [, y, z] = v3.sub(solveRig(p, figure).handL, [
            p.hlx,
            p.hly,
            p.hlz,
          ]);
          f[1] = (f[1] as number) + y;
          f[2] = (f[2] as number) + z;
        }
      });
    }
    return fits;
  }

  // A bar that moves. Its height runs between the same two ends as theirs.
  const goodArms = good.map(
    (r) => arm(hands, figure, r, backOf(r, goodTilt), goodTilt).hand,
  );
  const theirs = (clip.paths.good ?? []).map((p) => p.bar?.[1] as number);
  const [low, high] = [Math.min(...theirs), Math.max(...theirs)];
  const top = Math.max(...goodArms.map((h) => h[1]));
  const reach = rows.map((r, i) => arm(hands, figure, r, fits[i]?.[4], tilt));
  const barY = rows.map((_, i) => {
    const at = (i / n) * (source.length - 1);
    const a = source[Math.floor(at)]?.bar?.[1] as number;
    const b = source[Math.min(source.length - 1, Math.floor(at) + 1)]
      ?.bar?.[1] as number;
    return (a + (b - a) * (at % 1) - low) / (high - low);
  });
  let bottom = PLATE;
  const lay = (push: readonly number[]) =>
    fits.forEach((f, i) => {
      const { hand } = reach[i] as (typeof reach)[number];
      f[0] = grip;
      f[1] = bottom + (barY[i] as number) * (top - bottom);
      f[2] = hand[2] + (push[i] as number);
    });
  let push = rows.map(() => 0);
  lay(push);
  if (wants.touch === "chest") {
    // The chest's height under the bar at its lowest, with nothing in the way.
    const goodRow = goodArms.reduce(
      (best, h, i) => (h[1] < (goodArms[best]?.[1] as number) ? i : best),
      0,
    );
    const f = Float32Array.of(
      grip,
      top,
      0,
      goodTilt,
      backOf(good[goodRow] as Float32Array, goodTilt),
    );
    f[2] = goodArms[goodRow]?.[2] as number;
    const skin = skinOf(
      solvePose(hands, figure, good[goodRow] as Float32Array, f),
      figure,
    );
    bottom = edge(skin, 1, 1, f[2], BAR) - SOFT;
    lay(push);
    // Another form can bring the bar down over a higher part of the chest.
    for (let round = 0; round < 4; round++) {
      const more = fits.map((f, i) =>
        Math.max(
          0,
          edge(skinOf(pose(i, f), figure), 1, 1, f[2] as number, BAR) -
            SOFT -
            (f[1] as number),
        ),
      );
      if (more.every((m) => m < 0.001)) break;
      const lift = ease(more);
      fits.forEach((f, i) => {
        f[1] = (f[1] as number) + (lift[i] as number);
      });
    }
    return fits;
  }
  for (let round = 0; round < 6; round++) {
    // Lean over until the shoulder is an arm's length from the bar again.
    fits.forEach((f, i) => {
      const want = (reach[i] as (typeof reach)[number]).long;
      const off = (extra: number) => {
        f[3] = extra;
        const p = pose(i, f);
        return (
          v3.len(v3.sub([p.hlx, p.hly, p.hlz], shoulderOf(p, figure))) - want
        );
      };
      let [a, b] = [-0.3, 0.3];
      if (off(a) * off(b) > 0) {
        f[3] = Math.abs(off(a)) < Math.abs(off(b)) ? a : b;
        return;
      }
      const falls = off(a) > off(b);
      for (let k = 0; k < 24; k++) {
        const m = (a + b) / 2;
        if (off(m) > 0 === falls) a = m;
        else b = m;
      }
      f[3] = (a + b) / 2;
    });
    const more = fits.map((f, i) => {
      const front = edge(skinOf(pose(i, f), figure), 2, 1, f[1] as number, BAR);
      return Math.max(0, front + GAP - (f[2] as number));
    });
    if (more.every((m) => m < 0.001)) break;
    push = ease(push.map((p, i) => p + (more[i] as number)));
    lay(push);
  }
  return fits;
}

/** What lies on a bench. */
export const BACK = new Set<Part>(["trunk"]);
export const SEATED = new Set<Part>(["leg"]);
/** The lowest skin of these parts over the bench. */
export function lowest(skin: Skin, among: ReadonlySet<Part>): number {
  let low = Infinity;
  for (let i = 0; i < skin.count; i++) {
    if (!among.has(skin.parts[i] as Part)) continue;
    const [x, y, z] = [0, 1, 2].map(
      (k) => skin.at[i * 3 + k] as number,
    ) as Vec3;
    if (Math.abs(x) < BENCH.half && z > BENCH.head && z < BENCH.foot)
      low = Math.min(low, y);
  }
  return low;
}

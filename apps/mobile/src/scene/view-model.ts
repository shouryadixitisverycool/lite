// Camera and layout maths for the timeline. Pure and marked as worklets, so
// the UI thread draws with the same numbers hit testing uses, and vitest runs
// them in Node.
import type { Tower } from "./timeline-data";

/** Zoom levels, from a set out to a year. The thumb ruler's stops. */
export const LEVEL = {
  set: 0,
  lift: 1,
  session: 2,
  week: 3,
  year: 4,
} as const;
export const LEVEL_NAMES = ["Set", "Lift", "Session", "Week", "Year"] as const;

export const WEEK_PPD = 56;

/** Where a finger zooming in on something that isn't open stops. It opens when you let go. */
const SILL = 2.75;

/** Under this the nearest stop would be Session, which the finger isn't in yet. */
const DEEPEST = 2.55;

/**
 * The closest a finger that started zooming at `from` can bring you. `door`
 * means the camera is on something that opens as a page of its own.
 */
export function zoomFloor(from: number, door: boolean): number {
  "worklet";
  return from > 2.5 && door ? SILL : 0;
}

/** Where the zoom stands with a finger on it asking for `l`. Soft at both ends. */
export function heldZoom(
  l: number,
  from: number,
  door: boolean,
  min: number,
  max: number,
): number {
  "worklet";
  const lo = Math.max(min, zoomFloor(from, door));
  if (l > max) return max + (l - max) * 0.2;
  if (l >= lo) return l;
  const held = lo - (lo - l) * 0.1;
  return lo > 0 ? Math.max(lo - (SILL - DEEPEST), held) : held;
}

/**
 * What letting go at `l` means there: "in" opens what the camera is on, "week"
 * stops on the way because you came from years out, null is no door at all.
 */
export function throughDoor(
  l: number,
  from: number,
  door: boolean,
): "in" | "week" | null {
  "worklet";
  if (zoomFloor(from, door) === 0 || l >= 2.6) return null;
  return from < 3.4 ? "in" : "week";
}

/** Pixels a day takes at `level`. Week and year are exact; past a year it keeps going. */
export function pixelsPerDay(level: number, width: number): number {
  "worklet";
  const year = width / 372;
  return WEEK_PPD * (year / WEEK_PPD) ** Math.max(0, level - LEVEL.week);
}

/**
 * Screen x of the day the camera is on. Up close that's the middle, with what
 * you plan to the right. Out at a year it slides to the right edge, because
 * the days to come are empty and the year behind you isn't.
 */
export function anchorX(level: number, width: number): number {
  "worklet";
  const out = Math.min(1, Math.max(0, level - LEVEL.week));
  return width * (0.5 + 0.4 * out);
}

/** Height of one set's slab, from `near` up close down to a third of it a year out. */
export function slabHeight(level: number, near: number): number {
  "worklet";
  const t = Math.min(1, Math.max(0, level - LEVEL.week));
  return near * 0.62 ** t;
}

export interface Lane {
  /** Where this lane's floor is on screen. */
  y: number;
  /** Size against the front lane. */
  scale: number;
  /** Width of a tower against the front lane's. */
  wide: number;
  /** 1 is solid, lower fades into the air. */
  solid: number;
}

/** Room at the top of a raised lane for whose it is. */
export const LANE_HEAD = 36;

/** A raised lane never gets thinner than this. More people than fit means climbing. */
const LANE_MIN = 100;

/** Height of one raised lane, name and all, with `count` sharing the screen. */
export function laneGap(count: number, floorY: number, top: number): number {
  "worklet";
  const share = (floorY - top) / Math.max(1, count);
  return Math.min(140, Math.max(LANE_MIN, share));
}

/** How far you can climb past the lanes in front to reach the last one. */
export function laneClimb(count: number, floorY: number, top: number): number {
  "worklet";
  return Math.max(0, laneGap(count, floorY, top) * count - (floorY - top));
}

/** Where a climb let go at `at` settles: on a lane, or all the way at the last one. */
export function climbStop(at: number, reach: number, gap: number): number {
  "worklet";
  const lane = Math.round(at / gap) * gap;
  if (at >= reach || Math.abs(reach - at) < Math.abs(lane - at)) return reach;
  return Math.min(reach, Math.max(0, lane));
}

/**
 * The raised lane whose ground is under `y`, or -1. Climbing leaves lanes off
 * both ends, and those can't be touched.
 */
export function laneAt(
  y: number,
  count: number,
  floorY: number,
  top: number,
  climb: number,
): number {
  if (laneClimb(count, floorY, top) > 0 && (y < top || y > floorY + 14))
    return -1;
  let lane = 0;
  for (let i = 0; i < count; i++)
    if (y <= lanePlace(i, count, 1, floorY, top, climb).y + 14) lane = i;
  return lane;
}

/**
 * Lane `i` of `count`, 0 being yours. Flat (`tilt` 0) the friends' lanes stand
 * behind yours and recede to the horizon. Tilted up, the camera rises over
 * them and every lane gets its own ground, days lined up. `climb` is how far
 * up past the front ones it has gone.
 */
export function lanePlace(
  i: number,
  count: number,
  tilt: number,
  floorY: number,
  top: number,
  climb = 0,
): Lane {
  "worklet";
  const back = 1 / (1 + 0.42 * i);
  const horizon = floorY - 190;
  const flatY = horizon + (floorY - horizon) * back;
  const gap = laneGap(count, floorY, top);
  const upY = floorY - gap * i + climb;
  // The tallest tower stays under its own lane's name.
  const upScale = Math.max(0.05, (gap - LANE_HEAD) / (floorY - top - 40));
  const flatScale = i === 0 ? 1 : back * 0.8;
  return {
    y: flatY + (upY - flatY) * tilt,
    scale: flatScale + (upScale - flatScale) * tilt,
    wide: flatScale ** 0.6 + (0.72 - flatScale ** 0.6) * tilt,
    solid: (i === 0 ? 1 : 0.42 / (1 + 0.5 * (i - 1))) * (1 - tilt) + tilt,
  };
}

/** Screen x of `day`, for a lane drawn at `scale`. Far lanes move less, which is the parallax. */
export function dayX(
  day: number,
  cam: number,
  ppd: number,
  anchor: number,
  scale: number,
  tilt: number,
): number {
  "worklet";
  const depth = scale + (1 - scale) * tilt;
  return anchor + (day - cam) * ppd * depth;
}

/** First index in day-sorted `days` at or after `day`. */
export function lowerBound(days: readonly number[], day: number): number {
  "worklet";
  let lo = 0;
  let hi = days.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((days[mid] ?? 0) < day) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The stop nearest `day`. `stops` is sorted. */
export function nearestStop(stops: readonly number[], day: number): number {
  "worklet";
  const i = lowerBound(stops, day);
  const after = stops[i];
  const before = stops[i - 1];
  if (after === undefined) return before ?? day;
  if (before === undefined) return after;
  return day - before <= after - day ? before : after;
}

/** The tower under `day`, if one stands within reach. */
export function towerAt(
  towers: readonly Tower[],
  day: number,
  reach = 0.5,
): number {
  let best = -1;
  let far = reach;
  for (let i = 0; i < towers.length; i++) {
    const d = Math.abs((towers[i]?.day ?? 0) - day);
    if (d <= far) {
      far = d;
      best = i;
    }
  }
  return best;
}

/** Where plan `i` stands: past today, a fixed stride apart. */
export const PLAN_FIRST = 1.55;
export const PLAN_STRIDE = 2.05;
export function planDay(today: number, i: number): number {
  "worklet";
  return today + PLAN_FIRST + i * PLAN_STRIDE;
}

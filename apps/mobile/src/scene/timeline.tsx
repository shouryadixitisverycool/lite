import {
  Canvas,
  ClipOp,
  createPicture,
  Picture,
  type SkCanvas,
  type SkFont,
  Skia,
  type SkPathBuilder,
  useFont,
} from "@shopify/react-native-skia";
import { memo, useMemo } from "react";
import { type SharedValue, useDerivedValue } from "react-native-reanimated";
import { GROUPS } from "@/space/muscles";
import { useColors } from "@/ui/theme";
import { type Brushes, HAZE, makeBrushes, quad } from "./draw";
import {
  mondayOf,
  type Pile,
  type Plan,
  type Tower,
  toWeeks,
} from "./timeline-data";
import {
  anchorX,
  dayX,
  type Lane,
  laneClimb,
  lanePlace,
  lowerBound,
  pixelsPerDay,
  planDay,
  slabHeight,
} from "./view-model";

const FONT = require("@expo-google-fonts/barlow-condensed/600SemiBold/BarlowCondensed_600SemiBold.ttf");
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const DAYS = "SMTWTFS";
const OTHER = GROUPS.indexOf("other");
const DAY_MS = 86_400_000;

/** One row of days on the ground: a letter a day up close, a month name far out. */
export interface Tick {
  day: number;
  text: string;
  kind: "day" | "month" | "year";
}

/** Labels for every day the camera can reach. UTC maths on local day numbers, so DST can't shift them. */
export function makeTicks(from: number, to: number): Tick[] {
  const ticks: Tick[] = [];
  for (let d = Math.floor(from); d <= to; d++) {
    const date = new Date(d * DAY_MS);
    const first = date.getUTCDate() === 1;
    if (first)
      ticks.push({
        day: d,
        text: MONTHS[date.getUTCMonth()] ?? "",
        kind: "month",
      });
    if (first && date.getUTCMonth() === 0)
      ticks.push({ day: d, text: String(date.getUTCFullYear()), kind: "year" });
    ticks.push({
      day: d,
      text: `${DAYS[date.getUTCDay()]}${date.getUTCDate()}`,
      kind: "day",
    });
  }
  return ticks;
}

/**
 * Everyone's training on one ground, in one-point perspective. Your towers
 * stand in front; friends' stand behind on the same days. It redraws only
 * when the camera moves, so a still screen costs nothing.
 */
export const Timeline = memo(function Timeline({
  lanes,
  live,
  plans,
  runs,
  slab: near,
  today,
  home,
  cam,
  level,
  tilt,
  climb,
  width,
  height,
  floorY,
  top,
}: {
  /** Yours first, without the open workout. Each sorted by day. */
  lanes: readonly (readonly Tower[])[];
  /** Your open workout. */
  live: Tower | null;
  plans: readonly Plan[];
  /** Unbroken stretches of trained weeks, in days. */
  runs: readonly [number, number][];
  /** Height of one set up close. */
  slab: number;
  today: number;
  /** Where today's workout stands, or will. */
  home: number;
  cam: SharedValue<number>;
  level: SharedValue<number>;
  tilt: SharedValue<number>;
  /** How far up past the front lanes you've gone. */
  climb: SharedValue<number>;
  width: number;
  height: number;
  floorY: number;
  top: number;
}) {
  const c = useColors();
  const brushes = useMemo(() => makeBrushes(c), [c]);
  const small = useFont(FONT, 15);
  const big = useFont(FONT, 19);
  // The open workout changes with every set, and years of finished ones don't.
  // Kept apart, a set costs one tower and one week.
  const days = useMemo(() => lanes.map(asRow), [lanes]);
  const past = useMemo(() => lanes.map((l) => asRow(toWeeks(l))), [lanes]);
  const now = useMemo(() => (live ? asRow([live]) : null), [live]);
  const weeks = useMemo(() => {
    const mine = lanes[0];
    if (!live || !mine) return past;
    const monday = mondayOf(live.day);
    const week = toWeeks([
      ...mine.filter((t) => mondayOf(t.day) === monday),
      live,
    ]);
    const rest = past[0]?.piles.filter((w) => mondayOf(w.day) !== monday);
    return [
      asRow([...(rest ?? []), ...week].sort((a, b) => a.day - b.day)),
      ...past.slice(1),
    ];
  }, [lanes, past, live]);
  // The fullest week of anyone's just clears the title.
  const weekSlab = useMemo(
    () =>
      (floorY - top - 40) /
      Math.max(24, ...weeks.flatMap((w) => w.piles.map((p) => p.sets))),
    [weeks, floorY, top],
  );
  const first = Math.min(today - 40, ...days.map((d) => d.days[0] ?? today));
  const ticks = useMemo(
    () => makeTicks(first - 40, today + 10),
    [first, today],
  );
  const tickDays = useMemo(() => ticks.map((t) => t.day), [ticks]);

  const picture = useDerivedValue(() => {
    const L = level.value;
    const at = cam.value;
    const u = tilt.value;
    const up = climb.value;
    const ppd = pixelsPerDay(L, width);
    const slab = slabHeight(L, near);
    const eyeX = width / 2;
    const ax = anchorX(L, width);
    const eyeY = floorY - 330 + 330 * 0.4 * u;
    const k = 0.075 * (1 - u * 0.4);
    const far = Math.min(1, Math.max(0, L - 3));

    return createPicture((canvas) => {
      // Inside the workout nobody sees this, so a set logged there draws nothing.
      if (L <= 2) return;
      // The ground, running back to the horizon.
      const horizon = floorY - 200 - (floorY - top - 200) * u;
      const ground = Skia.PathBuilder.Make();
      quad(ground, 0, horizon, width, horizon, width, height, 0, height);
      canvas.drawPath(ground.build(), brushes.floor);

      // Mondays, as lines that converge. They fade out as weeks get narrow.
      if (ppd > 9) {
        const lines = Skia.PathBuilder.Make();
        const span = width / ppd;
        for (let d = Math.ceil(at - span); d < at + span; d++) {
          if ((((d + 3) % 7) + 7) % 7 !== 0) continue;
          const x = ax + (d - at) * ppd;
          const spread = 1 + (height - floorY) / 330;
          const back = 1 - (floorY - horizon) / 330;
          const tx = eyeX + (x - eyeX) * (Math.max(0.2, back) * (1 - u) + u);
          lines.moveTo(eyeX + (x - eyeX) * (spread * (1 - u) + u), height);
          lines.lineTo(x, floorY);
          lines.lineTo(tx, horizon);
        }
        canvas.drawPath(lines.build(), brushes.floorLine);
      }

      // Today: the tile the next workout will stand on.
      if (up < 1) {
        const w = Math.max(3, ppd * 0.72);
        const x = ax + (home - at) * ppd;
        const b = Skia.PathBuilder.Make();
        const by = floorY + (eyeY - floorY) * k * 1.4;
        const bx = (v: number) => v + (eyeX - v) * k * 1.4;
        const l = x - w / 2;
        const r = x + w / 2;
        quad(b, l, floorY, bx(l), by, bx(r), by, r, floorY);
        canvas.drawPath(b.build(), ppd > 9 ? brushes.inkLine : brushes.ink);
      }

      // Days fuse into weeks on the way out.
      const fuse = Math.min(1, Math.max(0, (L - 3.3) / 0.35));
      // More lanes than fit: the ones off either end mustn't cover the title
      // or the dates.
      const cut = u > 0.02 && laneClimb(lanes.length, floorY, top) > 0;
      if (cut) {
        canvas.save();
        canvas.clipRect(
          Skia.XYWHRect(0, top * u, width, floorY + 1 - top * u),
          ClipOp.Intersect,
          false,
        );
      }
      for (let i = lanes.length - 1; i >= 0; i--) {
        const p = lanePlace(i, lanes.length, u, floorY, top, up);
        // From far out the lanes behind would slide off their dates. Raising
        // them lines the days up, so that's where they show.
        const behind = i === 0 ? 1 : 1 - fuse * (1 - u);
        if (behind <= 0.01) continue;
        if (u > 0.02 && i > 0) {
          const line = Skia.PathBuilder.Make();
          line.moveTo(0, p.y).lineTo(width, p.y);
          brushes.floorLine.setAlphaf(u);
          canvas.drawPath(line.build(), brushes.floorLine);
          brushes.floorLine.setAlphaf(1);
        }
        const place = { at, ppd, width, ax, eyeX, eyeY, k, u };
        const laneDays = days[i];
        const laneWeeks = weeks[i];
        if (fuse < 1 && laneDays) {
          const look = {
            brushes,
            alpha: (1 - fuse) * behind,
            w: Math.max(1.6, Math.min(46, ppd * 0.66)),
            slab,
          };
          drawPiles(canvas, laneDays, p, place, look);
          if (i === 0 && now) drawPiles(canvas, now, p, place, look);
        }
        if (fuse > 0 && laneWeeks)
          drawPiles(canvas, laneWeeks, p, place, {
            brushes,
            alpha: fuse * behind,
            w: ppd * 7 * 0.84,
            slab: weekSlab,
          });
      }
      if (cut) canvas.restore();

      // Plans: hollow, because nobody has lifted them yet.
      const planned = 1 - Math.min(1, far * 3);
      if (planned > 0 && u < 0.5)
        for (let i = 0; i < plans.length; i++) {
          const plan = plans[i];
          if (!plan) continue;
          const x = ax + (planDay(today, i) - at) * ppd;
          if (x < -90 || x > width + 90) continue;
          const w = ppd * 1.35;
          const l = x - w / 2;
          let y = floorY;
          for (const s of plan.segments) {
            const hue = brushes.hues[s.group];
            const sh = s.sets * slab;
            if (hue) {
              const a = planned * (1 - u * 2);
              hue.front.setAlphaf(0.16 * a);
              hue.line.setAlphaf(a);
              const box = Skia.XYWHRect(l + 1, y - sh + 1, w - 2, sh - 2);
              canvas.drawRect(box, hue.front);
              canvas.drawRect(box, hue.line);
              hue.front.setAlphaf(1);
              hue.line.setAlphaf(1);
            }
            y -= sh;
          }
        }

      // The streak: ground that hasn't broken.
      const bar = Skia.PathBuilder.Make();
      for (const [a, b] of runs) {
        const x1 = Math.max(-4, ax + (a - at) * ppd + 1);
        const x2 = Math.min(
          width + 4,
          ax + (Math.min(b, today + 0.5) - at) * ppd - 1,
        );
        if (x2 > x1) bar.addRect(Skia.XYWHRect(x1, floorY + 34, x2 - x1, 5));
      }
      canvas.drawPath(bar.build(), brushes.ink);

      drawTicks(
        canvas,
        ticks,
        tickDays,
        at,
        ppd,
        width,
        ax,
        floorY,
        small,
        big,
        brushes.ink,
        brushes.muted,
        Math.floor(today),
      );
    });
  });

  return (
    <Canvas style={{ width, height }} pointerEvents="none">
      <Picture picture={picture} />
    </Canvas>
  );
});

/** Piles on one ground, with their days apart so the UI thread can search them. */
interface Row {
  piles: readonly Pile[];
  days: readonly number[];
}
const asRow = (piles: readonly Pile[]): Row => ({
  piles,
  days: piles.map((p) => p.day),
});

/** Every pile of one lane that's on screen, a path per colour. */
function drawPiles(
  canvas: SkCanvas,
  { piles, days }: Row,
  lane: Lane,
  {
    at,
    ppd,
    width,
    ax,
    eyeX,
    eyeY,
    k,
    u,
  }: {
    at: number;
    ppd: number;
    width: number;
    ax: number;
    eyeX: number;
    eyeY: number;
    k: number;
    u: number;
  },
  {
    brushes,
    alpha,
    w: full,
    slab,
  }: { brushes: Brushes; alpha: number; w: number; slab: number },
) {
  "worklet";
  const depth = lane.scale + (1 - lane.scale) * u;
  const from = lowerBound(days, at - ax / (ppd * depth) - 4);
  const to = lowerBound(days, at + (width - ax) / (ppd * depth) + 4);
  const w = full * lane.wide;
  const h = slab * lane.scale;
  const deep = w > 3.5;
  const joined = h > 6 && w > 12;
  const fronts: (SkPathBuilder | undefined)[] = [];
  const sides: (SkPathBuilder | undefined)[] = [];
  const lids: (SkPathBuilder | undefined)[] = [];
  const caps = Skia.PathBuilder.Make();
  const joints = Skia.PathBuilder.Make();
  const hollows: (SkPathBuilder | undefined)[] = [];
  for (let n = from; n < to; n++) {
    const t = piles[n];
    if (!t) continue;
    const x = dayX(t.day, at, ppd, ax, lane.scale, u);
    const l = x - w / 2;
    const r = x + w / 2;
    let y = lane.y;
    let last = -1;
    for (const s of t.segments) {
      const sh = s.sets * h;
      const y0 = y - sh;
      if (s.sets > 0) {
        last = s.group;
        fronts[s.group] ??= Skia.PathBuilder.Make();
        fronts[s.group]?.addRect(Skia.XYWHRect(l, y0, w, sh));
      }
      if (s.sets > 0 && deep && (r < eyeX || l > eyeX)) {
        const e = r < eyeX ? r : l;
        const ex = e + (eyeX - e) * k;
        sides[s.group] ??= Skia.PathBuilder.Make();
        quad(
          sides[s.group] as SkPathBuilder,
          e,
          y0,
          ex,
          y0 + (eyeY - y0) * k,
          ex,
          y + (eyeY - y) * k,
          e,
          y,
        );
      }
      if (joined)
        for (let j = 1; j < s.sets; j++)
          joints.addRect(Skia.XYWHRect(l, y - j * h - 0.5, w, 1));
      // Records sit at the top of their exercise.
      if (s.prs > 0)
        caps.addRect(
          Skia.XYWHRect(l, y0, w, Math.max(3, Math.min(h, 5) * s.prs)),
        );
      y = y0;
      // Sets still to do, one hollow slab each, like a plan.
      const open = s.open ?? 0;
      if (open > 0) {
        last = -1;
        hollows[s.group] ??= Skia.PathBuilder.Make();
        const gap = joined ? 1.5 : 0.5;
        for (let j = 0; j < open; j++) {
          y -= h;
          hollows[s.group]?.addRect(
            Skia.XYWHRect(
              l + gap,
              y + gap,
              w - gap * 2,
              Math.max(1, h - gap * 2),
            ),
          );
        }
      }
    }
    // Started, and nothing in it yet.
    if (t.live && t.segments.length === 0) {
      hollows[OTHER] ??= Skia.PathBuilder.Make();
      hollows[OTHER]?.addRect(
        Skia.XYWHRect(l + 1, y - h * 2 + 1, w - 2, Math.max(1, h * 2 - 2)),
      );
    }
    if (deep && y > eyeY && last >= 0) {
      const by = y + (eyeY - y) * k;
      lids[last] ??= Skia.PathBuilder.Make();
      quad(
        lids[last] as SkPathBuilder,
        l,
        y,
        l + (eyeX - l) * k,
        by,
        r + (eyeX - r) * k,
        by,
        r,
        y,
      );
    }
  }
  const hues = brushes.hazy[Math.round((1 - lane.solid) * HAZE)];
  for (let g = 0; g < brushes.hues.length; g++) {
    const hue = hues?.[g];
    if (!hue) continue;
    const side = sides[g];
    const lid = lids[g];
    const front = fronts[g];
    if (side) {
      hue.side.setAlphaf(alpha);
      canvas.drawPath(side.build(), hue.side);
      hue.side.setAlphaf(1);
    }
    if (lid) {
      hue.top.setAlphaf(alpha);
      canvas.drawPath(lid.build(), hue.top);
      hue.top.setAlphaf(1);
    }
    if (front) {
      hue.front.setAlphaf(alpha);
      canvas.drawPath(front.build(), hue.front);
      hue.front.setAlphaf(1);
    }
    const hollow = hollows[g];
    const line = brushes.hues[g]?.line;
    if (hollow && line) {
      const slabs = hollow.build();
      // Empty, but still in front of whoever stands behind.
      brushes.floor.setAlphaf(alpha);
      canvas.drawPath(slabs, brushes.floor);
      brushes.floor.setAlphaf(1);
      line.setAlphaf(alpha * lane.solid);
      canvas.drawPath(slabs, line);
      line.setAlphaf(1);
    }
  }
  if (joined) {
    brushes.ink.setAlphaf(0.16 * lane.solid * alpha);
    canvas.drawPath(joints.build(), brushes.ink);
    brushes.ink.setAlphaf(1);
  }
  brushes.cap.setAlphaf(lane.solid * alpha);
  canvas.drawPath(caps.build(), brushes.cap);
  brushes.cap.setAlphaf(1);
}

function drawTicks(
  canvas: Parameters<Parameters<typeof createPicture>[0]>[0],
  ticks: readonly Tick[],
  tickDays: readonly number[],
  at: number,
  ppd: number,
  width: number,
  ax: number,
  floorY: number,
  small: SkFont | null,
  big: SkFont | null,
  ink: ReturnType<typeof Skia.Paint>,
  muted: ReturnType<typeof Skia.Paint>,
  todayStart: number,
) {
  "worklet";
  if (!small || !big) return;
  const from = lowerBound(tickDays, at - ax / ppd - 400);
  let year = "";
  let yearX = Number.POSITIVE_INFINITY;
  const dayFade = Math.min(1, Math.max(0, (ppd - 22) / 16));
  for (let i = from; i < ticks.length; i++) {
    const t = ticks[i];
    if (!t) continue;
    const x = ax + (t.day - at) * ppd;
    // Nothing past today has a date: plans don't.
    if (x > width + 20 || t.day > todayStart) break;
    if (x < -60 && t.kind !== "year") continue;
    if (t.kind === "day") {
      if (dayFade <= 0) continue;
      const paint = t.day === todayStart ? ink : muted;
      paint.setAlphaf(dayFade);
      const tw = small.measureText(t.text).width;
      canvas.drawText(t.text, x + (ppd - tw) / 2, floorY + 24, paint, small);
      paint.setAlphaf(1);
    } else if (t.kind === "month") {
      if (dayFade >= 1 || ppd < 0.55) continue;
      muted.setAlphaf(1 - dayFade);
      canvas.drawText(t.text, x, floorY + 24, muted, small);
      muted.setAlphaf(1);
    } else if (ppd < 6) {
      if (x < 20) year = t.text;
      else {
        yearX = Math.min(yearX, x);
        canvas.drawText(t.text, x, floorY + 62, ink, big);
      }
    }
  }
  // The year you're in stays in the corner until the next one pushes it out.
  if (year)
    canvas.drawText(year, Math.min(20, yearX - 64), floorY + 62, ink, big);
}

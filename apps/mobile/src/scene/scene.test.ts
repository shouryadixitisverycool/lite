import { describe, expect, it } from "vitest";
import { blockHeight, blockWidth, fitType, isThrow } from "./block-size";
import {
  liveTower,
  mondayOf,
  type Tower,
  tallness,
  toWeeks,
  weekRuns,
} from "./timeline-data";
import {
  anchorX,
  climbStop,
  dayX,
  heldZoom,
  LEVEL,
  laneAt,
  laneClimb,
  lanePlace,
  lowerBound,
  nearestStop,
  pixelsPerDay,
  throughDoor,
  towerAt,
  zoomFloor,
} from "./view-model";

describe("isThrow", () => {
  it("takes a long push or a quick flick on the key", () => {
    expect(isThrow({ translationY: -90, velocityY: -50 })).toBe(true);
    expect(isThrow({ translationY: -30, velocityY: -900 })).toBe(true);
  });
  it("leaves a nudge, a slow short push and a downward flick alone", () => {
    expect(isThrow({ translationY: -10, velocityY: -900 })).toBe(false);
    expect(isThrow({ translationY: -40, velocityY: -100 })).toBe(false);
    expect(isThrow({ translationY: 60, velocityY: 900 })).toBe(false);
  });
});

describe("blocks", () => {
  it("grow with weight and reps, and stop at the edges", () => {
    expect(blockHeight(50_000, 100_000, 100, 300)).toBe(200);
    expect(blockHeight(500_000, 100_000, 100, 300)).toBe(300);
    expect(blockHeight(-20_000, 100_000, 100, 300)).toBe(100);
    expect(blockWidth(10, 100, 200)).toBe(150);
    expect(blockWidth(60, 100, 200)).toBe(200);
  });
  it("shrinks long numbers to fit", () => {
    expect(fitType("102.5", 200, 168)).toBeLessThan(fitType("80", 200, 168));
  });
});

describe("camera", () => {
  it("fits a week at week and a year at year", () => {
    expect(390 / pixelsPerDay(LEVEL.week, 390)).toBeCloseTo(7, 0);
    expect(390 / pixelsPerDay(LEVEL.year, 390)).toBeCloseTo(372, 0);
  });
  it("rests on the nearest stop, and on an end past the last", () => {
    expect(nearestStop([1, 5, 9], 6.5)).toBe(5);
    expect(nearestStop([1, 5, 9], 7.5)).toBe(9);
    expect(nearestStop([1, 5, 9], 40)).toBe(9);
    expect(nearestStop([1, 5, 9], -3)).toBe(1);
    expect(nearestStop([], 4)).toBe(4);
    expect(lowerBound([1, 5, 9], 5)).toBe(1);
  });
  it("moves far lanes less, and lines the days up once raised", () => {
    const near = dayX(3, 0, 50, 400, 1, 0);
    const far = dayX(3, 0, 50, 400, 0.5, 0);
    expect(far - 200).toBeLessThan(near - 200);
    expect(dayX(3, 0, 50, 400, 0.5, 1)).toBe(near);
  });
  it("keeps every raised lane on screen, front one lowest", () => {
    const ys = [0, 1, 2, 3, 4].map((i) => lanePlace(i, 5, 1, 600, 150).y);
    expect(ys).toEqual([...ys].sort((a, b) => b - a));
    expect(Math.min(...ys)).toBeGreaterThan(150);
  });
  it("climbs to the lanes that don't fit, and nowhere when they all do", () => {
    expect(laneClimb(4, 600, 150)).toBe(0);
    const reach = laneClimb(12, 600, 150);
    expect(lanePlace(11, 12, 1, 600, 150, 0).y).toBeLessThan(150);
    const last = lanePlace(11, 12, 1, 600, 150, reach).y;
    expect(last).toBeGreaterThan(150);
    expect(last).toBeLessThanOrEqual(600);
    // A flat timeline doesn't move, however far up you were.
    expect(lanePlace(3, 12, 0, 600, 150, reach).y).toBe(
      lanePlace(3, 12, 0, 600, 150, 0).y,
    );
  });
  it("settles a climb on a lane, or right at the last one", () => {
    expect(climbStop(120, 750, 100)).toBe(100);
    expect(climbStop(-30, 750, 100)).toBe(0);
    expect(climbStop(735, 750, 100)).toBe(750);
    expect(climbStop(900, 750, 100)).toBe(750);
  });
  it("only touches lanes that are on screen", () => {
    const reach = laneClimb(12, 600, 150);
    expect(laneAt(590, 12, 600, 150, 0)).toBe(0);
    expect(laneAt(590, 12, 600, 150, 200)).toBe(2);
    expect(laneAt(640, 12, 600, 150, 200)).toBe(-1);
    expect(laneAt(120, 12, 600, 150, 0)).toBe(-1);
    expect(laneAt(160, 12, 600, 150, reach)).toBe(11);
    // Everyone fits: the dates under the front lane are still yours.
    expect(laneAt(640, 3, 600, 150, 0)).toBe(0);
  });
  it("stops at the door of what isn't open, and goes in on letting go", () => {
    expect(zoomFloor(3, true)).toBeGreaterThan(2.5);
    expect(zoomFloor(3, false)).toBe(0);
    expect(zoomFloor(1, true)).toBe(0);
    expect(throughDoor(2, 3, true)).toBe("in");
    expect(throughDoor(2, 4, true)).toBe("week");
    expect(throughDoor(2.9, 3, true)).toBeNull();
    expect(throughDoor(2, 3, false)).toBeNull();
  });
  it("never lets a held zoom slip past the door", () => {
    expect(heldZoom(3.4, 3, true, 0, 4.6)).toBe(3.4);
    // However far the finger goes, the nearest stop is still Week.
    for (const l of [2.5, 1, -3])
      expect(Math.round(heldZoom(l, 3, true, 0, 4.6))).toBe(LEVEL.week);
    expect(heldZoom(1, 3, false, 0, 4.6)).toBe(1);
    expect(heldZoom(1, 2, false, 2, 4.6)).toBeCloseTo(1.9);
    expect(heldZoom(5.6, 3, true, 0, 4.6)).toBeCloseTo(4.8);
  });
  it("finds the tower under a finger", () => {
    const t = [1.4, 3.5].map((day) => ({ day }) as never);
    expect(towerAt(t, 3.2)).toBe(1);
    expect(towerAt(t, 2.4)).toBe(-1);
  });
});

describe("weekRuns", () => {
  it("joins trained weeks and breaks at a missed one", () => {
    // 20000 is Thursday 4 Oct 2024.
    const monday = mondayOf(20000);
    expect(new Date(monday * 86_400_000).getUTCDay()).toBe(1);
    expect(weekRuns([monday + 1, monday + 9, monday + 22])).toEqual([
      [monday, monday + 14],
      [monday + 21, monday + 28],
    ]);
  });
});

describe("toWeeks", () => {
  it("adds up a week and keeps each muscle at the same depth", () => {
    const monday = mondayOf(20000);
    const t = (day: number, ...segments: [number, number, number][]) =>
      ({
        day,
        segments: segments.map(([group, sets, prs]) => ({ group, sets, prs })),
      }) as Tower;
    const weeks = toWeeks([
      t(monday + 0.5, [2, 4, 0], [0, 3, 1]),
      t(monday + 2.5, [0, 2, 0], [1, 5, 0]),
      t(monday + 7.5, [4, 1, 0]),
    ]);
    expect(weeks).toEqual([
      {
        day: monday + 3.5,
        sets: 14,
        segments: [
          { group: 0, sets: 5, prs: 1 },
          { group: 1, sets: 5, prs: 0 },
          { group: 2, sets: 4, prs: 0 },
        ],
      },
      {
        day: monday + 10.5,
        sets: 1,
        segments: [{ group: 4, sets: 1, prs: 0 }],
      },
    ]);
  });

  it("keeps today in the middle up close and near the right edge a year out", () => {
    expect(anchorX(0, 400)).toBe(200);
    expect(anchorX(3, 400)).toBe(200);
    expect(anchorX(4, 400)).toBe(360);
    expect(anchorX(4.6, 400)).toBe(360);
  });
});

describe("liveTower", () => {
  it("counts logged sets as solid and the rest as still to do", () => {
    const set = (done: boolean, prKinds: string[] = []) => ({ done, prKinds });
    const tower = liveTower(
      {
        id: "00000000-0000-7000-8000-000000000001" as Tower["id"],
        title: " Push ",
        startedAt: "2026-05-04T10:00:00.000Z",
      },
      [
        { group: "chest", sets: [set(true, ["weight"]), set(false)] },
        { group: "back", sets: [set(false)] },
      ],
      500_000,
      0,
    );
    expect(tower).toMatchObject({ title: "Push", sets: 1, prs: 1, live: true });
    expect(tower.segments.map((s) => [s.sets, s.open])).toEqual([
      [1, 1],
      [0, 1],
    ]);
    expect(tallness(tower)).toBe(3);
  });
});

import { epley1RM } from "@lite/core";
import { describe, expect, it } from "vitest";
import {
  availableMetrics,
  axisLabel,
  formatMetric,
  helpChange,
  layoutChart,
  metricValue,
  rangeChange,
} from "./chart";
import {
  clockTime,
  compactVolume,
  dayMonthLabel,
  groupByMonth,
  longDateLabel,
  nextSetType,
  otherMonthLabel,
  prBannerTitle,
  restLabel,
  roundOneRm,
  shortDateLabel,
  spaceUnit,
  vsLastTimeWords,
  weekStrip,
} from "./logic";

// Local-time dates, so the tests pass in any time zone.
const local = (y: number, m: number, d: number, h = 12, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();

describe("weekStrip", () => {
  it("runs Monday to Sunday around today, marking trained, today and future days", () => {
    // Wednesday 16 December 2026.
    const days = weekStrip(
      ["2026-12-14", "2026-12-16", "2026-12-09"],
      local(2026, 12, 16),
    );
    expect(days.map((d) => d.date)).toEqual([
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
      "2026-12-18",
      "2026-12-19",
      "2026-12-20",
    ]);
    expect(days.map((d) => d.letter).join("")).toBe("MTWTFSS");
    expect(days.filter((d) => d.trained).map((d) => d.name)).toEqual([
      "Monday",
      "Wednesday",
    ]);
    expect(days.findIndex((d) => d.isToday)).toBe(2);
    expect(days.map((d) => d.isFuture)).toEqual([
      false,
      false,
      false,
      true,
      true,
      true,
      true,
    ]);
  });

  it("starts on the previous Monday when today is Sunday", () => {
    const days = weekStrip([], local(2026, 12, 20));
    expect(days[0]?.date).toBe("2026-12-14");
    expect(days[6]?.isToday).toBe(true);
    expect(days.some((d) => d.isFuture)).toBe(false);
  });

  it("crosses a month boundary", () => {
    const days = weekStrip([], local(2027, 1, 1));
    expect(days[0]?.date).toBe("2026-12-28");
    expect(days[6]?.date).toBe("2027-01-03");
  });
});

describe("date labels", () => {
  it("drops the year inside the current year", () => {
    expect(shortDateLabel(local(2026, 12, 14), local(2026, 12, 16))).toBe(
      "Mon, 14 Dec",
    );
    expect(shortDateLabel(local(2025, 3, 2), local(2026, 12, 16))).toBe(
      "Sun, 2 Mar 2025",
    );
    expect(shortDateLabel(Number.NaN, 0)).toBeNull();
  });

  it("spells out the long date with a 24-hour time", () => {
    expect(longDateLabel(local(2026, 12, 16, 7, 5))).toBe(
      "Wednesday, 16 December 2026 at 07:05",
    );
  });

  it("puts the day before the month, with the year when it isn't this one", () => {
    const now = local(2027, 1, 3);
    expect(dayMonthLabel(local(2027, 1, 2), now)).toBe("2 Jan");
    expect(dayMonthLabel(local(2026, 12, 18), now)).toBe("18 Dec 2026");
  });

  it("gives a clock time two digits for the hour", () => {
    expect(clockTime(local(2026, 12, 16, 9, 5))).toBe("09:05");
    expect(clockTime(local(2026, 12, 16, 0, 0))).toBe("00:00");
    expect(clockTime(local(2026, 12, 16, 19, 41))).toBe("19:41");
  });

  it("names the month only when it isn't this one", () => {
    const now = local(2026, 12, 1);
    expect(otherMonthLabel(local(2026, 12, 1, 0), now)).toBeNull();
    expect(otherMonthLabel(local(2026, 11, 30), now)).toBe("Nov");
    expect(otherMonthLabel(local(2025, 12, 18), now)).toBe("Dec 2025");
    expect(otherMonthLabel(Number.NaN, now)).toBeNull();
  });
});

describe("groupByMonth", () => {
  it("keeps newest-first order and starts a section at each new month", () => {
    const items = [
      local(2026, 12, 16),
      local(2026, 12, 2),
      local(2026, 11, 30),
      Number.NaN,
    ];
    const sections = groupByMonth(items, (ms) => ms);
    expect(sections.map((s) => [s.title, s.items.length])).toEqual([
      ["December 2026", 2],
      ["November 2026", 1],
      ["Undated", 1],
    ]);
  });
});

describe("against last time", () => {
  const last = { previousStartedAt: "2026-06-08T18:00:00.000Z" };
  const now = Date.parse("2026-06-15T18:00:00.000Z");
  const words = (volumeDeltaG: number, repsDelta: number, setsDelta: number) =>
    vsLastTimeWords({ ...last, volumeDeltaG, repsDelta, setsDelta }, "kg", now);

  it("leads with the volume, then the reps and sets that changed", () => {
    expect(words(350_000, -1, 2)).toEqual({
      title: "350\u00a0kg more than last time",
      details: "8 Jun, 1 fewer rep, 2 more sets",
    });
    expect(words(-350_000, 0, 0).title).toBe("350\u00a0kg less than last time");
  });

  it("leads with what changed when the volume didn't", () => {
    expect(words(0, 4, 1).title).toBe("4 more reps than last time");
    expect(words(0, 0, -1).title).toBe("1 fewer set than last time");
    // Under half a kilo more.
    expect(words(250, 4, 0).title).toBe("4 more reps than last time");
    expect(words(0, 0, 0)).toEqual({
      title: "Same as last time",
      details: "8 Jun",
    });
  });
});

describe("PR labels", () => {
  it("names one, two or many records", () => {
    expect(prBannerTitle(["oneRm"])).toBe("New estimated max PR");
    expect(prBannerTitle(["duration"])).toBe("New time PR");
    expect(prBannerTitle(["weight", "oneRm"])).toBe(
      "New weight and estimated max PRs",
    );
    expect(prBannerTitle(["weight", "oneRm", "volume"])).toBe("3 new PRs");
    expect(prBannerTitle(["fromTheFuture"])).toBe("New personal PR");
    expect(prBannerTitle([])).toBe("New PR");
  });
});

describe("set types and rest", () => {
  it("cycles normal, warm-up, drop, failure and back", () => {
    expect(nextSetType("normal")).toBe("warmup");
    expect(nextSetType("warmup")).toBe("drop");
    expect(nextSetType("drop")).toBe("failure");
    expect(nextSetType("failure")).toBe("normal");
    expect(nextSetType("myo")).toBe("normal");
  });

  it("labels rest choices", () => {
    expect(restLabel(null)).toBe("Default (1:30)");
    expect(restLabel(0)).toBe("Off");
    expect(restLabel(45)).toBe("45 s");
    expect(restLabel(150)).toBe("2:30");
  });
});

describe("numbers", () => {
  it("compacts big volumes", () => {
    expect(compactVolume(820_000, "kg")).toBe("820 kg");
    expect(compactVolume(12_400_000, "kg")).toBe("12.4k kg");
    expect(compactVolume(0, "lb")).toBe("0 lb");
  });

  it("widens only the space between k or M and the unit", () => {
    expect(spaceUnit("140.8k kg")).toBe("140.8k\u00a0 kg");
    expect(spaceUnit("1.2M lb")).toBe("1.2M\u00a0 lb");
    expect(spaceUnit("820 kg")).toBe("820 kg");
    expect(spaceUnit("38 h 20 min")).toBe("38 h 20 min");
  });

  it("rounds an estimated max to half kilos", () => {
    expect(roundOneRm(93_333, "kg")).toBe(93_500);
    expect(roundOneRm(null, "kg")).toBeNull();
  });

  it("rounds an estimated max the same before and after core rounds it to a gram", () => {
    // 225 lb × 5, right at the edge between 262 and 263 lb.
    const raw = epley1RM(102_058, 5);
    expect(roundOneRm(raw, "lb")).toBe(roundOneRm(Math.round(raw), "lb"));
    expect(formatMetric(raw, "oneRm", "lb")).toBe("263 lb");
  });
});

const point = (
  day: number,
  values: Partial<{
    bestOneRmG: number | null;
    bestWeightG: number | null;
    totalVolumeG: number;
    bestReps: number | null;
    bestDurationS: number | null;
  }>,
) => ({
  workoutId: `w${day}`,
  startedAt: new Date(local(2026, 12, day)).toISOString(),
  bestWeightG: null,
  bestOneRmG: null,
  totalVolumeG: 0,
  bestReps: null,
  bestDurationS: null,
  bestDistanceM: null,
  ...values,
});

describe("progress chart", () => {
  it("offers weight metrics for a lift and reps only for bodyweight work", () => {
    const lift = [
      point(1, {
        bestOneRmG: 90_000,
        bestWeightG: 80_000,
        totalVolumeG: 1,
        bestReps: 5,
      }),
    ];
    expect(availableMetrics(lift)).toEqual(["oneRm", "weight", "volume"]);
    const pullups = [point(1, { bestReps: 12 })];
    expect(availableMetrics(pullups)).toEqual(["reps"]);
    const plank = [point(1, { bestDurationS: 90 })];
    expect(availableMetrics(plank)).toEqual(["duration"]);
    expect(metricValue(point(1, { totalVolumeG: 0 }), "volume")).toBeNull();
  });

  it("charts help below zero, and reps beside it", () => {
    const helped = [
      point(1, { bestWeightG: -30_000, bestReps: 8 }),
      point(2, { bestWeightG: 0, bestReps: 5 }),
    ];
    expect(availableMetrics(helped)).toEqual(["weight", "reps"]);
    expect(helped.map((p) => metricValue(p, "weight"))).toEqual([-30_000, 0]);
    // Never any help: a flat line at 0 says nothing.
    expect(
      availableMetrics([point(1, { bestWeightG: 0, bestReps: 5 })]),
    ).toEqual(["reps"]);
    const layout = layoutChart(
      [
        { timeMs: 0, value: -30_000 },
        { timeMs: 1, value: 0 },
      ],
      200,
      100,
    );
    expect(layout.max).toBe(0);
    expect(layout.min).toBeLessThan(-30_000);
    expect(layout.bestIndex).toBe(1);
    expect(rangeChange([-30_000, -20_000])).toBeNull();
    expect(helpChange([-30_000, -20_000], "kg")).toEqual({
      text: "10 kg less help",
      worse: false,
    });
    expect(helpChange([-20_000, null, -30_000], "kg")?.worse).toBe(true);
    expect(helpChange([-20_000, 5_000], "kg")).toBeNull();
    expect(formatMetric(-20_000, "weight", "kg")).toBe("20 kg\u00a0help");
    expect(formatMetric(0, "weight", "kg")).toBe("No help");
    expect(axisLabel(-20_000, "weight", "kg", true)).toBe("20 kg");
    // The two can share a chart.
    expect(axisLabel(5_000, "weight", "kg", true)).toBe("+5 kg");
    expect(axisLabel(5_000, "weight", "kg", false)).toBe("5 kg");
  });

  it("formats each metric in the viewer's unit", () => {
    expect(formatMetric(102_500, "oneRm", "kg")).toBe("102.5 kg");
    expect(formatMetric(1, "reps", "kg")).toBe("1 rep");
    expect(formatMetric(125, "duration", "kg")).toBe("2:05");
  });

  it("places points by time inside the inset and draws segments between them", () => {
    const layout = layoutChart(
      [
        { timeMs: 0, value: 100 },
        { timeMs: 50, value: null },
        { timeMs: 100, value: 200 },
      ],
      220,
      120,
      10,
    );
    expect(layout.points.map((p) => p.index)).toEqual([0, 2]);
    const [a, b] = layout.points;
    expect(a?.x).toBe(10);
    expect(b?.x).toBe(210);
    // Higher values sit higher, inside the box.
    expect((b?.y ?? 0) < (a?.y ?? 0)).toBe(true);
    for (const p of layout.points) {
      expect(p.y).toBeGreaterThanOrEqual(10);
      expect(p.y).toBeLessThanOrEqual(110);
    }
    expect(layout.segments).toHaveLength(1);
    const s = layout.segments[0];
    const dx = (b?.x ?? 0) - (a?.x ?? 0);
    const dy = (b?.y ?? 0) - (a?.y ?? 0);
    expect(s?.length).toBeCloseTo(Math.hypot(dx, dy));
    expect(s?.angle).toBeCloseTo(Math.atan2(dy, dx));
    expect(layout.bestIndex).toBe(2);
  });

  it("centres a single session and handles an empty or unmeasured box", () => {
    const one = layoutChart([{ timeMs: 5, value: 80 }], 200, 100, 0);
    expect(one.points[0]?.x).toBe(100);
    expect(one.segments).toEqual([]);
    expect(layoutChart([], 200, 100).points).toEqual([]);
    expect(layoutChart([{ timeMs: 1, value: 1 }], 0, 100).points).toEqual([]);
  });

  it("gives the same help every session as much room as the same weight", () => {
    const range = (value: number) => {
      const { min, max } = layoutChart([{ timeMs: 5, value }], 200, 100);
      return max - min;
    };
    expect(range(-20_000)).toBeCloseTo(range(20_000));
  });

  it("gives ties for best to the latest session", () => {
    const layout = layoutChart(
      [
        { timeMs: 0, value: 100 },
        { timeMs: 1, value: 100 },
      ],
      100,
      100,
    );
    expect(layout.bestIndex).toBe(1);
  });

  it("measures change across the range", () => {
    expect(rangeChange([100, null, 110])).toBeCloseTo(10);
    expect(rangeChange([100])).toBeNull();
  });
});

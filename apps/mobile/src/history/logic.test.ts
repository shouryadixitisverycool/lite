import { describe, expect, it } from "vitest";
import {
  availableMetrics,
  formatMetric,
  metricValue,
  rangeChange,
} from "./chart";
import {
  compactVolume,
  moveEntry,
  prBadgeLabel,
  prBannerTitle,
  restLabel,
  roundOneRm,
  shortDateLabel,
  signed,
  vsLastTimeItems,
  workoutClock,
} from "./logic";

// Local-time dates, so the tests pass in any time zone.
const local = (y: number, m: number, d: number, h = 12, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();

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
});

describe("vs last time", () => {
  it("signs every delta and adds the percent change", () => {
    expect(signed(3)).toBe("+3");
    expect(signed(-2)).toBe("−2");
    expect(signed(0)).toBe("±0");
    const items = vsLastTimeItems(
      {
        setsDelta: 2,
        repsDelta: -4,
        volumeDeltaG: 350_000,
        volumePercentChange: 8.4,
      },
      "kg",
    );
    expect(items).toEqual([
      { label: "Sets", value: "+2", trend: 1 },
      { label: "Reps", value: "−4", trend: -1 },
      { label: "Volume", value: "+350 kg", trend: 1 },
      { label: "Change", value: "+8%", trend: 1 },
    ]);
  });

  it("leaves out the percent when last time had no volume", () => {
    const items = vsLastTimeItems(
      {
        setsDelta: 0,
        repsDelta: 0,
        volumeDeltaG: 0,
        volumePercentChange: null,
      },
      "kg",
    );
    expect(items.map((i) => i.value)).toEqual(["±0", "±0", "±0 kg"]);
  });
});

describe("PR labels", () => {
  it("names one, two or many records", () => {
    expect(prBannerTitle(["oneRm"])).toBe("New e1RM PR");
    expect(prBannerTitle(["weight", "oneRm"])).toBe("New weight and e1RM PRs");
    expect(prBannerTitle(["weight", "oneRm", "volume"])).toBe("3 new PRs");
    expect(prBannerTitle(["fromTheFuture"])).toBe("New personal PR");
    expect(prBannerTitle([])).toBe("New PR");
  });

  it("badges a set row by kind", () => {
    expect(prBadgeLabel("oneRm")).toBe("e1RM PR");
    expect(prBadgeLabel("weight")).toBe("Weight PR");
    expect(prBadgeLabel("duration")).toBe("Time PR");
    expect(prBadgeLabel("fromTheFuture")).toBe("PR");
  });
});

describe("set types and rest", () => {
  it("labels rest choices", () => {
    expect(restLabel(null)).toBe("Default (1:30)");
    expect(restLabel(0)).toBe("Off");
    expect(restLabel(45)).toBe("45 s");
    expect(restLabel(150)).toBe("2:30");
  });
});

describe("moveEntry", () => {
  it("swaps with the neighbour, and refuses at the ends", () => {
    expect(moveEntry(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveEntry(["a", "b", "c"], "b", 1)).toEqual(["a", "c", "b"]);
    expect(moveEntry(["a", "b", "c"], "a", -1)).toBeNull();
    expect(moveEntry(["a", "b", "c"], "c", 1)).toBeNull();
    expect(moveEntry(["a"], "z", 1)).toBeNull();
  });
});

describe("numbers", () => {
  it("formats the workout clock", () => {
    expect(workoutClock(0, 65_000)).toBe("1:05");
    expect(workoutClock(0, 3_725_000)).toBe("1:02:05");
    expect(workoutClock(10_000, 0)).toBe("0:00");
  });

  it("compacts big volumes", () => {
    expect(compactVolume(820_000, "kg")).toBe("820 kg");
    expect(compactVolume(12_400_000, "kg")).toBe("12.4k kg");
    expect(compactVolume(0, "lb")).toBe("0 lb");
  });

  it("rounds an e1RM to half kilos", () => {
    expect(roundOneRm(93_333, "kg")).toBe(93_500);
    expect(roundOneRm(null, "kg")).toBeNull();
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

  it("formats each metric in the viewer's unit", () => {
    expect(formatMetric(102_500, "oneRm", "kg")).toBe("102.5 kg");
    expect(formatMetric(1, "reps", "kg")).toBe("1 rep");
    expect(formatMetric(125, "duration", "kg")).toBe("2:05");
  });

  it("measures change across the range", () => {
    expect(rangeChange([100, null, 110])).toBeCloseTo(10);
    expect(rangeChange([100])).toBeNull();
  });
});

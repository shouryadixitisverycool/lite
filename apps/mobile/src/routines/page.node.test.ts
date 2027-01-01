import { DatabaseSync } from "node:sqlite";
import type {
  RoutineFolderView,
  RoutineSummary,
  Uuid,
  Weekday,
} from "@lite/core";
import { describe, expect, it } from "vitest";
import { expoSqliteDriver } from "../data/expo-sqlite-driver";
import { fakeExpoDatabase } from "../data/fake-expo-database";
import { BENCH, homeFixture, kg, ME, PLANK } from "../home/home.testing";
import {
  cutLine,
  folderTabs,
  nameSize,
  OTHER,
  placeOf,
  readRoutinePage,
  spokenWhen,
  whenText,
} from "./page";

// Local time on purpose: Wednesday 17 June 2026, 18:00.
const NOW = new Date(2026, 5, 17, 18).getTime();
const HOUR = 3_600_000;

const folder = (id: string, name = id) =>
  ({ id, name, routineCount: 0 }) as unknown as RoutineFolderView;
const routine = (
  id: string,
  folderId: string | null = null,
  weekdays: Weekday[] = [],
) => ({ id, name: id, folderId, weekdays }) as unknown as RoutineSummary;

const page = (
  routines: RoutineSummary[],
  folders: RoutineFolderView[] = [],
  finished: [string, number][] = [],
) => ({
  list: { folders, routines },
  finishedMs: new Map(finished) as ReadonlyMap<Uuid, number>,
});

/** The folder and routine the page is on. */
const at = (
  p: ReturnType<typeof page>,
  picked: Parameters<typeof placeOf>[1] = null,
) => {
  const place = placeOf(folderTabs(p.list), picked, p, NOW);
  return place && [place.tab.name, place.routine?.id ?? null, place.index];
};

it("reads every routine with its lifts at once", async () => {
  const t = await homeFixture(
    expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:"))),
    NOW,
  );
  const push = await t.routine("Push", [3], [[BENCH, [kg(80, 5), kg(80, 5)]]]);
  const core = await t.routine("Core", [], [[PLANK, [{ durationS: 60 }]]]);
  const empty = await t.routine("Empty", [], []);
  await t.workout("Push", [-30, -29], [[BENCH, [kg(80, 5)]]], push);
  const p = await t.store.read((db) => readRoutinePage(db, ME));
  expect(p.lifts.get(push)?.map((l) => [l.weightG, l.sets])).toEqual([
    [80_000, "2 sets of 5"],
  ]);
  expect(p.lifts.get(core)?.map((l) => l.sets)).toEqual(["1 set of 1:00"]);
  expect(p.lifts.get(empty)).toEqual([]);
  expect(p.finishedMs.get(push)).toBe(NOW - 29 * HOUR);
});

it("knows when you last did a routine from before the latest 200 workouts", async () => {
  const t = await homeFixture(
    expoSqliteDriver(fakeExpoDatabase(new DatabaseSync(":memory:"))),
    NOW,
  );
  const old = await t.routine("Old", [], []);
  const push = await t.routine("Push", [], []);
  const never = await t.routine("Never", [], []);
  await t.workout("Old", [-5001, -5000], [], old);
  for (let i = 0; i < 200; i++)
    await t.workout("Push", [-i * 24 - 2, -i * 24 - 1], [], push);
  const p = await t.store.read((db) => readRoutinePage(db, ME));
  expect(p.finishedMs.has(old)).toBe(false);
  expect(p.lastMs.get(old)).toBe(NOW - 5000 * HOUR);
  expect(p.lastMs.get(push)).toBe(NOW - HOUR);
  expect(p.lastMs.has(never)).toBe(false);
});

describe("folderTabs", () => {
  it("has every folder, then the routines in none or in one that's gone", () => {
    const tabs = folderTabs({
      folders: [folder("a", "Main"), folder("b", "Empty")],
      routines: [routine("1", "a"), routine("2"), routine("3", "gone")],
    });
    expect(tabs.map((t) => [t.name, t.routines.map((r) => r.id)])).toEqual([
      ["Main", ["1"]],
      ["Empty", []],
      ["Other", ["2", "3"]],
    ]);
    expect(tabs.at(-1)).toMatchObject({ key: OTHER, folder: null });
  });

  it("has no Other when every routine is in a folder", () => {
    expect(folderTabs({ folders: [folder("a")], routines: [] })).toHaveLength(
      1,
    );
    expect(folderTabs({ folders: [], routines: [] })).toEqual([]);
  });
});

describe("placeOf", () => {
  const folders = [folder("a"), folder("b"), folder("c")];

  it("opens on today's routine, in whichever folder it is", () => {
    const routines = [
      routine("1", "a", [4]),
      routine("2", "b"),
      routine("3", "b", [3]),
    ];
    expect(at(page(routines, folders))).toEqual(["b", "3", 1]);
    // Once that's done, on what comes next.
    expect(at(page(routines, folders, [["3", NOW - HOUR]]))).toEqual([
      "a",
      "1",
      0,
    ]);
  });

  it("opens on the only thing there is", () => {
    expect(at(page([]))).toBeNull();
    expect(at(page([], folders))).toEqual(["a", null, 0]);
    expect(at(page([routine("1")]))).toEqual(["Other", "1", 0]);
  });

  it("stays on what you picked, also when it moves to another folder", () => {
    const picked = { tab: "a" as Uuid, index: 0, id: "1" as Uuid };
    const today = routine("9", "c", [3]);
    expect(at(page([routine("1", "a"), today], folders), picked)).toEqual([
      "a",
      "1",
      0,
    ]);
    expect(
      at(page([routine("0", "b"), routine("1", "b"), today], folders), picked),
    ).toEqual(["b", "1", 1]);
  });

  it("shows the neighbour of one that's deleted, and today's when its folder is gone too", () => {
    const picked = { tab: "a" as Uuid, index: 2, id: "3" as Uuid };
    const left = [routine("1", "a"), routine("2", "a"), routine("9", "c", [3])];
    expect(at(page(left, folders), picked)).toEqual(["a", "2", 1]);
    expect(at(page(left.slice(2), folders), picked)).toEqual(["a", null, 0]);
    expect(at(page([routine("9", "c", [3])], [folder("c")]), picked)).toEqual([
      "c",
      "9",
      0,
    ]);
  });
});

describe("whenText", () => {
  const says = (weekdays: Weekday[], hours?: number) =>
    whenText(
      { weekdays },
      hours === undefined ? undefined : NOW + hours * HOUR,
      NOW,
    );

  it("says its days, soonest first", () => {
    expect(says([3])).toBe("Today");
    expect(says([1, 3, 5])).toBe("Today, then Fri, Mon");
    expect(says([1, 4])).toBe("Next on Thu, then Mon");
    expect(says([2])).toBe("Next on Tue");
    expect(says([1, 2, 3, 4, 5, 6, 7])).toBe("Every day");
  });

  it("says when today's is done", () => {
    expect(says([3], -2)).toBe("Done today");
    expect(says([1, 3], -2)).toBe("Done today, next on Mon");
    expect(says([1, 2, 3, 4, 5, 6, 7], -2)).toBe("Done today");
    // Last week's doesn't count for today.
    expect(says([3], -7 * 24)).toBe("Today");
  });

  it("says when you last did one with no days", () => {
    expect(says([])).toBe("Not done yet");
    expect(says([], -2)).toMatch(/^Done today/);
    expect(says([], -24)).toMatch(/^Done yesterday/i);
  });
});

it("tells a screen reader the days by name, and when you did it", () => {
  const spoken = (weekdays: Weekday[], hours?: number) =>
    spokenWhen(
      { weekdays },
      hours === undefined ? undefined : NOW + hours * HOUR,
      NOW,
    );
  expect(spoken([1, 3])).toBe("Monday, Wednesday, today");
  expect(spoken([1, 3], -2)).toBe("Monday, Wednesday, today, Done today");
  expect(spoken([1], -48)).toBe("Monday");
  expect(spoken([])).toBe("Not done yet");
  expect(spoken([], -24)).toBe("Done yesterday");
});

describe("nameSize", () => {
  const box = { width: 175, height: 220 };
  const size = (name: string) => nameSize(name, box, [28, 112]);

  it("fits the longest word and the whole name in the box", () => {
    expect(size("Push")).toBeGreaterThan(85);
    expect(size("Upper body")).toBeGreaterThan(size("Lower body strength"));
    expect(size("Hypertrophy")).toBeLessThan(size("Legs"));
  });

  it("lets a Chinese, Japanese or Korean name break between its letters", () => {
    // Five letters, each as wide as it's tall: three lines of two.
    // Vietnamese marks take no room.
    expect(size("Ng\u1ef1c")).toBe(size("Nguc"));
    const chinese = size("\u4e0a\u534a\u8eab\u8bad\u7ec3");
    expect(chinese).toBeGreaterThan(50);
    expect(chinese).toBeLessThanOrEqual(66);
    expect(size("\uc62c\ub9bc\ud53d\ub9ac\ud504\ud305")).toBeGreaterThan(50);
    // The long mark stays with the letter before it.
    expect(size("\u30d7\u30ec\u30fc")).toBeLessThanOrEqual(87);
  });

  it("counts a joined emoji as one", () => {
    const weightlifter = "\u{1f3cb}\u{1f3fd}\u200d\u2640\ufe0f";
    expect(size(weightlifter)).toBe(size("\u{1f3cb}"));
  });

  it.each([
    // How wide the font file says each word is, for each point of its size.
    ["PUSH", 1.89],
    ["Push", 1.627],
    ["Mommy", 2.631],
    ["Hypertrophy", 3.983],
    ["HYPERTROPHY", 5.28],
    ["routine", 2.314],
    ["Go\u2192", 1.93],
    ["A\u2192B", 1.945],
    // DejaVu Sans Bold, as wide as the phone's own face gets.
    ["Жим", 2.743],
    ["СПИНА", 4.019],
    ["Мощь", 3.42],
    ["Πλάτη", 3.507],
    ["\u0633\u062d\u0628", 3.06],
    ["\u0634\u0635\u0636", 4.08],
  ])("never breaks %s, however narrow the phone", (word, wide) => {
    // The smallest size at normal text, 1.3x, 1.5x and 2x.
    for (const least of [28, 36.4, 42, 44.8])
      for (const width of [132, 151, 175])
        expect(
          nameSize(word, { width, height: 220 }, [least, 112]) * wide,
        ).toBeLessThanOrEqual(width);
  });

  it("stops at the ends of its range", () => {
    expect(size("A")).toBe(112);
    expect(size("Upper body ".repeat(12))).toBe(28);
    expect(size("")).toBe(112);
  });
});

describe("cutLine", () => {
  // Two lines of a name at 2x text, and its sets under it.
  const blocks = [
    { top: 100, height: 70, fontSize: 32 },
    { top: 170, height: 30, fontSize: 28 },
  ];
  it.each([
    ["above the words", 90, 0],
    ["in the first line", 110, 10],
    ["in the second line", 155, 20],
    ["between the lines", 135, 0],
    ["in the sets", 175, 5],
    ["under the letters only", 199, 0],
    ["below it all", 300, 0],
  ])("ends the page %s", (_, end, cut) =>
    expect(cutLine(end, blocks)).toBeCloseTo(cut),
  );

  it("goes by the phone's own count of the lines", () => {
    // Android 14 draws 32 as about 28, so four lines are as tall as three and a half.
    const name = { top: 0, height: 122, fontSize: 32 };
    expect(cutLine(61, [{ ...name, lines: 4 }])).toBe(0);
    expect(cutLine(61, [name])).toBeGreaterThan(0);
  });
});

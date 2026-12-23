import { describe, expect, it } from "vitest";
import { fillFromHint, hintFor, inFront, progress, setLabels } from "./logic";

const done = (weightG: number | null, reps: number | null) => ({
  weightG,
  reps,
});

describe("inFront", () => {
  const set = (
    id: string,
    completedAt: string | null,
    weightG: number | null = null,
    reps: number | null = null,
  ) => ({ id, completedAt, weightG, reps });
  const entries = [
    {
      id: "bench",
      lastTime: [done(60_000, 8)],
      sets: [set("b1", "then", 65_000, 8), set("b2", null), set("b3", null)],
    },
    { id: "row", lastTime: [done(40_000, 10)], sets: [set("r1", null)] },
    { id: "curl", lastTime: [], sets: [set("c1", "then", 20_000, 12)] },
  ];
  const at = (entryId: string, setId: string | null = null) => {
    const f = inFront(entries, { entryId, setId });
    return [f.entry?.id, f.set?.id, f.grams, f.reps];
  };

  it("follows the workout, and carries the last set's load when there's no hint", () => {
    const f = inFront(entries, null);
    expect([f.entry?.id, f.set?.id, f.grams, f.reps]).toEqual([
      "bench",
      "b2",
      65_000,
      8,
    ]);
  });

  it("stays on what you picked", () => {
    expect(at("row")).toEqual(["row", "r1", 40_000, 10]);
    expect(at("bench", "b1")).toEqual(["bench", "b1", 65_000, 8]);
    expect(at("curl", "c1")).toEqual(["curl", "c1", 20_000, 12]);
  });

  it("moves on from a finished exercise, unless nothing is left or it has no sets yet", () => {
    expect(at("curl").slice(0, 2)).toEqual(["bench", "b2"]);
    const curl = { id: "curl", lastTime: [], sets: [set("c1", "then")] };
    const bare = { id: "bare", lastTime: [], sets: [] };
    const front = (id: string, ...list: (typeof curl)[]) =>
      inFront(list, { entryId: id, setId: null }).entry?.id;
    expect(front("curl", curl)).toBe("curl");
    expect(front("bare", ...[entries[0] as typeof curl, bare])).toBe("bare");
  });

  it("goes back to the next set when your pick is gone", () => {
    expect(at("deleted", "x").slice(0, 2)).toEqual(["bench", "b2"]);
    expect(at("bench", "x").slice(0, 2)).toEqual(["bench", "b2"]);
  });

  it("has nothing in front in an empty workout", () => {
    expect(inFront([], null)).toMatchObject({
      grams: 0,
      reps: 0,
      setIndex: -1,
    });
  });
});

describe("hintFor", () => {
  const lastTime = [done(60_000, 8), done(62_500, 6), done(65_000, 5)];

  it("hints the set at the same index last time", () => {
    expect(hintFor(0, lastTime)).toEqual({ weightG: 60_000, reps: 8 });
    expect(hintFor(2, lastTime)).toEqual({ weightG: 65_000, reps: 5 });
  });

  it("gives no hint past last time's set count, or with no last time", () => {
    expect(hintFor(3, lastTime)).toBeNull();
    expect(hintFor(0, [])).toBeNull();
  });
});

describe("fillFromHint", () => {
  const hint = { weightG: 60_000, reps: 8 };

  it("fills both empty fields from the hint", () => {
    expect(fillFromHint(done(null, null), hint)).toEqual(hint);
  });

  it("keeps a value the user entered and fills only the empty one", () => {
    expect(fillFromHint(done(70_000, null), hint)).toEqual({ reps: 8 });
    expect(fillFromHint(done(null, 3), hint)).toEqual({ weightG: 60_000 });
  });

  it("changes nothing when both are set or there's no hint", () => {
    expect(fillFromHint(done(70_000, 3), hint)).toEqual({});
    expect(fillFromHint(done(null, null), null)).toEqual({});
  });
});

const row = (id: string, completed: boolean) => ({
  id,
  completedAt: completed ? "2026-12-16T09:00:00.000Z" : null,
});

describe("progress", () => {
  it("makes the first incomplete set, in entry then set order, the current row", () => {
    const entries = [
      { sets: [row("a1", true), row("a2", true)] },
      { sets: [row("b1", true), row("b2", false), row("b3", false)] },
    ];
    expect(progress(entries).currentSetId).toBe("b2");
  });

  it("skips a set left incomplete earlier, so the current row is the first one still open", () => {
    const entries = [{ sets: [row("a1", false), row("a2", true)] }];
    expect(progress(entries).currentSetId).toBe("a1");
  });

  it("has no current row when every set is done or there are none", () => {
    expect(progress([{ sets: [row("a1", true)] }]).currentSetId).toBeNull();
    expect(progress([]).currentSetId).toBeNull();
  });

  it("counts done sets, all sets, and the incomplete sets finishing drops", () => {
    const entries = [
      { sets: [row("a1", true), row("a2", false)] },
      { sets: [] },
      { sets: [row("b1", true), row("b2", false), row("b3", false)] },
    ];
    expect(progress(entries)).toMatchObject({ done: 2, total: 5, toDrop: 3 });
  });
});

describe("setLabels", () => {
  it("numbers normal sets and letters warm-up, drop and failure sets", () => {
    expect(
      setLabels([
        "warmup",
        "warmup",
        "normal",
        "normal",
        "drop",
        "failure",
        "normal",
      ]),
    ).toEqual(["W", "W", "1", "2", "D", "F", "3"]);
  });

  it("shows a set type this app doesn't know as Set", () => {
    expect(setLabels(["normal", "cluster", "normal"])).toEqual([
      "1",
      "Set",
      "2",
    ]);
  });
});

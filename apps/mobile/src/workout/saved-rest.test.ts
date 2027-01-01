import { startRest } from "@lite/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyRestChange,
  changeMain,
  endedRests,
  endRests,
  loadRests,
  NO_RESTS,
  passRests,
  restsAfterLog,
  restsAfterUndo,
  type SavedRest,
  type SavedRests,
  saveRests,
  showSides,
  splitRests,
  turnTo,
} from "./saved-rest";

const kv = vi.hoisted(() => new Map<string, string>());
/** How long the next write takes, in turns of the event loop. */
const slow = vi.hoisted(() => ({ turns: 0 }));
vi.mock("expo-sqlite/kv-store", () => {
  const wait = async () => {
    const turns = slow.turns;
    slow.turns = 0;
    for (let i = 0; i < turns; i++) await new Promise((r) => setTimeout(r));
  };
  return {
    default: {
      getItem: async (key: string) => kv.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        await wait();
        kv.set(key, value);
      },
      removeItem: async (key: string) => {
        await wait();
        kv.delete(key);
      },
    },
  };
});

const T0 = Date.parse("2026-06-17T12:00:00.000Z");
const MIN = 60_000;
const rest: SavedRest = {
  workoutId: "w1",
  entryId: "e1",
  setId: "s1",
  side: null,
  timer: startRest(T0, 90),
};
const left: SavedRest = { ...rest, side: "left" };
const right: SavedRest = {
  ...rest,
  side: "right",
  timer: startRest(T0 + 30_000, 90),
};
const only = (one: SavedRest): SavedRests => ({ rests: [one], upNext: null });
/** Both sides rest and the left one is next. */
const both: SavedRests = { rests: [left, right], upNext: "left" };

beforeEach(() => kv.clear());

describe("saved rests", () => {
  it("gives back a rest that is running or over", async () => {
    await saveRests(only(rest));
    for (const at of [T0 + 20_000, T0 + 2 * MIN, T0 + 5 * MIN])
      expect(await loadRests(at)).toEqual(only(rest));
  });

  it("gives back both sides and which is next", async () => {
    await saveRests(both);
    expect(await loadRests(T0)).toEqual(both);
  });

  it("still reads a rest saved by a version without sides", async () => {
    const { workoutId, timer } = rest;
    const old = { workoutId, entryId: null, setId: null, side: null, timer };
    kv.set("rest", JSON.stringify({ workoutId, timer }));
    expect(await loadRests(T0)).toEqual(only(old));
    kv.set("rest", JSON.stringify({ workoutId, setId: "s1", timer }));
    expect(await loadRests(T0)).toEqual(only({ ...old, setId: "s1" }));
  });

  it("keeps the set's label, and ignores one that isn't text", async () => {
    await saveRests(only({ ...rest, label: "Bench press, set 2" }));
    expect((await loadRests(T0)).rests[0]?.label).toBe("Bench press, set 2");
    kv.set("rest", JSON.stringify({ rests: [{ ...rest, label: 2 }] }));
    expect(await loadRests(T0)).toEqual(only(rest));
  });

  it("drops a rest that ended half an hour ago, and only that one", async () => {
    await saveRests(both);
    const at = left.timer.endsAt + 30 * MIN;
    expect(right.timer.endsAt).toBe(left.timer.endsAt + 0.5 * MIN);
    expect((await loadRests(at - 1)).rests).toEqual([left, right]);
    expect((await loadRests(at)).rests).toEqual([right]);
    expect((await loadRests(at + 0.5 * MIN)).rests).toEqual([]);
  });

  it("has nothing after the rests were cleared, or before the first one", async () => {
    expect(await loadRests(T0)).toEqual(NO_RESTS);
    await saveRests(only(rest));
    await saveRests(NO_RESTS);
    expect(await loadRests(T0)).toEqual(NO_RESTS);
    expect(kv.size).toBe(0);
  });

  it.each([
    "",
    "null",
    "not json",
    "[]",
    '"rest"',
    '{"rests":null}',
    '{"rests":[null,1,{}]}',
    '{"workoutId":"w1"}',
    '{"workoutId":"w1","timer":null}',
    `{"workoutId":"w1","timer":{"startedAt":${T0},"endsAt":"soon","readyMs":90000}}`,
    `{"workoutId":"w1","timer":{"startedAt":${T0},"endsAt":${T0}}}`,
    `{"timer":{"startedAt":${T0},"endsAt":${T0},"readyMs":90000}}`,
  ])("reads the unusable value %j as no rest", async (value) => {
    kv.set("rest", value);
    expect(await loadRests(T0)).toEqual(NO_RESTS);
  });

  it("keeps the last of two quick changes, even when the first write is slow", async () => {
    slow.turns = 3;
    void saveRests(only(rest));
    void saveRests(NO_RESTS);
    expect(await loadRests(T0)).toEqual(NO_RESTS);
    expect(kv.size).toBe(0);
  });
});

describe("the rests of two sides", () => {
  it("shows the side you do next large", () => {
    expect(splitRests(both)).toEqual({ main: left, other: right });
    expect(splitRests({ ...both, upNext: "right" })).toEqual({
      main: right,
      other: left,
    });
  });

  it("shows no large one when only the side you just did rests", () => {
    expect(splitRests({ rests: [left], upNext: "right" })).toEqual({
      main: null,
      other: left,
    });
  });

  it("shows the newest one large with no side next", () => {
    expect(splitRests({ ...both, upNext: null })).toEqual({
      main: right,
      other: left,
    });
    expect(splitRests(only(rest))).toEqual({ main: rest, other: null });
    expect(splitRests(NO_RESTS)).toEqual({ main: null, other: null });
  });

  it("ends only a side's own rest when you log that side", () => {
    const again = { ...left, setId: "s2", timer: startRest(T0 + MIN, 90) };
    expect(restsAfterLog(both, again, "right")).toEqual({
      rests: [right, again],
      upNext: "right",
    });
    // Resting is off, so it starts none.
    expect(restsAfterLog(both, { ...left, timer: null }, "right")).toEqual({
      rests: [right],
      upNext: "right",
    });
  });

  it("ends both for an even set, and for another exercise or workout", () => {
    expect(restsAfterLog(both, rest, "left")).toEqual(only(rest));
    for (const other of [{ entryId: "e2" }, { workoutId: "w2" }]) {
      const logged = { ...left, ...other };
      expect(restsAfterLog(both, logged, "right").rests).toEqual([logged]);
    }
    expect(restsAfterLog(only(rest), left, "right").rests).toEqual([left]);
  });

  it("changes or ends the large one and leaves the other", () => {
    const timer = { ...left.timer, endsAt: left.timer.endsAt + 15_000 };
    expect(changeMain(both, "w1", timer).rests).toEqual([
      { ...left, timer },
      right,
    ]);
    expect(changeMain(both, "w1", null).rests).toEqual([right]);
  });

  it("starts an even rest from a preset only when nothing rests", () => {
    const { timer } = rest;
    expect(changeMain(NO_RESTS, "w1", timer)).toEqual(
      only({ workoutId: "w1", entryId: null, setId: null, side: null, timer }),
    );
    expect(changeMain(NO_RESTS, "w1", null)).toBe(NO_RESTS);
    const waiting: SavedRests = { rests: [left], upNext: "right" };
    expect(changeMain(waiting, "w1", timer)).toBe(waiting);
  });

  it("ends the rests of a set, or of one side of it", () => {
    expect(endRests(both, "s1", T0).rests).toEqual([]);
    expect(endRests(both, "s1", T0, "left").rests).toEqual([right]);
    // It started before the set was split.
    expect(endRests(only(rest), "s1", T0, "left").rests).toEqual([]);
    expect(endRests(both, "s2", T0)).toBe(both);
  });

  it("passes a set's rests on to another set", () => {
    expect(passRests(both, "s1", "s2").rests.map((r) => r.setId)).toEqual([
      "s2",
      "s2",
    ]);
    expect(passRests(both, "s3", "s2")).toBe(both);
  });

  it("follows the side you turn to, only in the exercise that rests", () => {
    expect(turnTo(both, "e1", "right")).toEqual({ ...both, upNext: "right" });
    expect(turnTo(both, "e1", "left")).toBe(both);
    expect(turnTo(both, "e2", "right")).toBe(both);
    expect(turnTo(only(rest), "e1", "right").upNext).toBeNull();
  });
});

describe("two rests on a set that isn't split", () => {
  // The right one ends last, although the left is next.
  const single = showSides(both, false, T0 + MIN);
  const end = right.timer.endsAt;

  it("shows the one that ends last, and both again on a split set", () => {
    expect(splitRests(single)).toEqual({ main: right, other: null });
    expect(showSides(single, false, T0 + MIN)).toBe(single);
    expect(showSides(single, true, T0 + MIN)).toEqual(both);
    expect(showSides(both, true, T0 + MIN)).toBe(both);
    expect(showSides(NO_RESTS, false, T0)).toBe(NO_RESTS);
  });

  it("doesn't bring back a hidden one that ended", () => {
    const later = left.timer.endsAt;
    expect(showSides(single, true, later).rests).toEqual([right]);
    // The one you saw end stays.
    expect(showSides(single, true, end).rests).toEqual([right]);
  });

  it("ends both with Skip, in the app and on the notification", () => {
    expect(changeMain(single, "w1", null).rests).toEqual([]);
    const { startedAt } = right.timer;
    const press = { side: null, startedAt, knownEnds: [end] };
    expect(applyRestChange(single, { ...press, endsAt: null }).rests).toEqual(
      [],
    );
    const more = applyRestChange(single, { ...press, endsAt: end + MIN });
    expect(splitRests(more).main?.timer.endsAt).toBe(end + MIN);
    expect(more.rests[0]).toBe(left);
  });

  it("keeps showing the same one after −15, and the hidden one ends no later", () => {
    const shorter = { ...right.timer, endsAt: left.timer.endsAt - 15_000 };
    const next = changeMain(single, "w1", shorter);
    expect(splitRests(next).main).toEqual({ ...right, timer: shorter });
    expect(next.rests[0]?.timer.endsAt).toBe(shorter.endsAt - 1);
    const longer = { ...right.timer, endsAt: end + 15_000 };
    expect(changeMain(single, "w1", longer).rests[0]).toBe(left);
  });

  it("ends a hidden one that was already over, with the set you undo", () => {
    const over = left.timer.endsAt;
    expect(endRests(single, "s1", over, "right").rests).toEqual([]);
    expect(endRests(single, "s1", over - 1, "right").rests).toEqual([left]);
    expect(endRests(single, "s1", over, "left").rests).toEqual([right]);
  });

  it("is still one after a restart", async () => {
    await saveRests(single);
    expect(await loadRests(T0 + MIN)).toEqual(single);
  });

  it("stays one when you log a side elsewhere, and starts afresh without a rest", () => {
    const again = { ...left, setId: "s2", timer: startRest(T0 + MIN, 90) };
    expect(restsAfterLog(single, again, "right").single).toBe(true);
    expect(
      restsAfterLog({ rests: [], upNext: null, single: true }, left, "right")
        .single,
    ).toBeUndefined();
  });
});

describe("a press on the notification", () => {
  const { startedAt, endsAt } = rest.timer;
  const knownEnds = [endsAt];
  const change = { side: null, startedAt, knownEnds };
  const more = only({
    ...rest,
    timer: { ...rest.timer, endsAt: endsAt + MIN },
  });

  it("ends the rest, or moves its end and keeps the rest of it", () => {
    const saved = only(rest);
    expect(applyRestChange(saved, { ...change, endsAt: null }).rests).toEqual(
      [],
    );
    expect(applyRestChange(saved, { ...change, endsAt: endsAt + MIN })).toEqual(
      more,
    );
  });

  it("changes only the side it was about", () => {
    const stop = { ...change, side: "left" as const, endsAt: null };
    expect(applyRestChange(both, stop).rests).toEqual([right]);
    expect(applyRestChange(both, { ...stop, side: "right" })).toBe(both);
  });

  it("applies a second press whether or not the first one was", () => {
    const stop = {
      ...change,
      knownEnds: [endsAt, endsAt + MIN],
      endsAt: null,
    };
    expect(applyRestChange(only(rest), stop).rests).toEqual([]);
    expect(applyRestChange(more, stop).rests).toEqual([]);
  });

  it("saves a rest from being dropped as too old", async () => {
    await saveRests(only(rest));
    // Over at 3:00, forgotten at 33:00. A minute more at 32:30.
    const late = { ...change, endsAt: T0 + 33.5 * MIN };
    expect((await loadRests(T0 + 33 * MIN)).rests).toEqual([]);
    const now = await loadRests(T0 + 33 * MIN, [late]);
    expect(now.rests[0]?.timer.endsAt).toBe(late.endsAt);
  });

  it("leaves a newer rest, a changed one and no rest alone", () => {
    const saved = only(rest);
    const stop = { ...change, endsAt: null };
    expect(
      applyRestChange(saved, { ...stop, startedAt: startedAt - MIN }),
    ).toBe(saved);
    expect(applyRestChange(saved, { ...stop, knownEnds: [1] })).toBe(saved);
    expect(applyRestChange(NO_RESTS, stop)).toBe(NO_RESTS);
  });
});

describe("undoing a log", () => {
  const log = (
    before: SavedRests,
    one: SavedRest,
    upNext: SavedRests["upNext"] = null,
  ) => {
    const after = restsAfterLog(before, one, upNext);
    return {
      after,
      log: {
        workoutId: one.workoutId,
        entryId: "e1",
        setId: "s2",
        side: one.side,
        ended: endedRests(before, after),
        upNext: before.upNext,
        single: before.single,
      },
    };
  };
  const second: SavedRest = {
    ...rest,
    setId: "s2",
    timer: startRest(T0 + 20_000, 90),
  };

  it("brings back the rest it ended, unless that's over", () => {
    const l = log(only(rest), second);
    expect(l.after.rests).toEqual([second]);
    expect(restsAfterUndo(l.after, l.log, T0 + 30_000).rests).toEqual([rest]);
    expect(restsAfterUndo(l.after, l.log, T0 + 91_000).rests).toEqual([]);
  });

  it("keeps a rest you started since, and leaves the old one away", () => {
    const l = log(only(rest), second);
    const own = { ...rest, entryId: null, setId: null };
    expect(restsAfterUndo(only(own), l.log, T0 + 30_000).rests).toEqual([own]);
  });

  it("brings back two sides' rests as the one they showed as", () => {
    const hidden = { ...both, single: true };
    const l = log(hidden, { ...second, entryId: "e2" });
    expect(restsAfterUndo(l.after, l.log, T0 + 30_000)).toEqual(hidden);
  });

  it("brings back a side's rest beside the other side's", () => {
    const again: SavedRest = { ...second, side: "left" };
    const l = log(both, again, "right");
    expect(l.after.rests).toEqual([right, again]);
    expect(restsAfterUndo(l.after, l.log, T0 + 30_000)).toMatchObject({
      rests: [left, right],
      upNext: "left",
    });
  });
});

import { startRest } from "@lite/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyRestChange, loadRest, saveRest } from "./saved-rest";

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
const rest = { workoutId: "w1", setId: "s1", timer: startRest(T0, 90) };

beforeEach(() => kv.clear());

describe("saved rest", () => {
  it("gives back a rest that is running, ready or just over", async () => {
    await saveRest(rest);
    for (const at of [T0 + 20_000, T0 + 2 * MIN, T0 + 5 * MIN])
      expect(await loadRest(at)).toEqual(rest);
  });

  it("still reads a rest saved without its set, by an older version", async () => {
    const { workoutId, timer } = rest;
    kv.set("rest", JSON.stringify({ workoutId, timer }));
    expect(await loadRest(T0)).toEqual({ workoutId, setId: null, timer });
  });

  it("keeps the set's label, and ignores one that isn't text", async () => {
    await saveRest({ ...rest, label: "Bench press, set 2" });
    expect((await loadRest(T0))?.label).toBe("Bench press, set 2");
    kv.set("rest", JSON.stringify({ ...rest, label: 2 }));
    expect(await loadRest(T0)).toEqual(rest);
  });

  it("drops a rest that was over half an hour ago", async () => {
    await saveRest(rest);
    // Over at 3:00.
    expect(await loadRest(T0 + 33 * MIN - 1)).toEqual(rest);
    expect(await loadRest(T0 + 33 * MIN)).toBeNull();
  });

  it("has nothing after the rest was cleared, or before the first one", async () => {
    expect(await loadRest(T0)).toBeNull();
    await saveRest(rest);
    await saveRest(null);
    expect(await loadRest(T0)).toBeNull();
  });

  it.each([
    "",
    "null",
    "not json",
    "[]",
    '"rest"',
    '{"workoutId":"w1"}',
    '{"workoutId":"w1","timer":null}',
    `{"workoutId":"w1","timer":{"startedAt":${T0},"endsAt":"soon","readyMs":90000}}`,
    `{"workoutId":"w1","timer":{"startedAt":${T0},"endsAt":${T0}}}`,
    `{"timer":{"startedAt":${T0},"endsAt":${T0},"readyMs":90000}}`,
  ])("reads the unusable value %j as no rest", async (value) => {
    kv.set("rest", value);
    expect(await loadRest(T0)).toBeNull();
  });

  it("keeps the last of two quick changes, even when the first write is slow", async () => {
    slow.turns = 3;
    void saveRest(rest);
    void saveRest(null);
    expect(await loadRest(T0)).toBeNull();
    expect(kv.size).toBe(0);
  });
});

describe("a press on the notification", () => {
  const { startedAt, endsAt } = rest.timer;
  const knownEnds = [endsAt];

  it("ends the rest, or moves its end and keeps the rest of it", () => {
    expect(
      applyRestChange(rest, { startedAt, knownEnds, endsAt: null }),
    ).toBeNull();
    expect(
      applyRestChange(rest, {
        startedAt,
        knownEnds,
        endsAt: endsAt + MIN,
      }),
    ).toEqual({
      ...rest,
      timer: { ...rest.timer, endsAt: endsAt + MIN },
    });
  });

  it("applies a second press whether or not the first one was", () => {
    const more = {
      ...rest,
      timer: { ...rest.timer, endsAt: endsAt + MIN },
    };
    const stop = {
      startedAt,
      knownEnds: [endsAt, endsAt + MIN],
      endsAt: null,
    };
    expect(applyRestChange(rest, stop)).toBeNull();
    expect(applyRestChange(more, stop)).toBeNull();
  });

  it("saves a rest from being dropped as too old", async () => {
    await saveRest(rest);
    // Over at 3:00, forgotten at 33:00. A minute more at 32:30.
    const more = {
      startedAt,
      knownEnds,
      endsAt: T0 + 33.5 * MIN,
    };
    expect(await loadRest(T0 + 33 * MIN)).toBeNull();
    const now = await loadRest(T0 + 33 * MIN, more);
    expect(now?.timer.endsAt).toBe(more.endsAt);
  });

  it("leaves a newer rest, a changed one and no rest alone", () => {
    const stop = { startedAt, knownEnds, endsAt: null };
    expect(applyRestChange(rest, { ...stop, startedAt: startedAt - MIN })).toBe(
      rest,
    );
    expect(applyRestChange(rest, { ...stop, knownEnds: [1] })).toBe(rest);
    expect(applyRestChange(null, stop)).toBeNull();
  });
});

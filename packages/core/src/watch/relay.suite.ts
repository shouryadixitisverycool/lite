import { describe, expect, it } from "vitest";
import {
  WATCH_HANDLED_LIMIT,
  WATCH_INBOX_LIMIT,
  WATCH_STATE_MAX_BYTES,
} from "../protocol/constants.ts";
import { createUuidv7Generator } from "../protocol/ids.ts";
import type {
  WatchCommandPayload,
  WatchStatePayload,
} from "../protocol/types.ts";
import { utf8ByteLength } from "../protocol/utf8.ts";
import { EVEN_SET } from "../sync/store.ts";
import { parseWatchCommand } from "./commands.ts";
import { WatchCommandsFailedError, type WatchRelayOptions } from "./relay.ts";
import { buildHandled, encodeWatchState } from "./state.ts";
import {
  createHarness,
  id,
  must,
  nth,
  type RelayHarness,
  type RelayTestStore,
  RIA,
  S,
  SAM,
  seedWorkout,
  settle,
  type WorkoutFixture,
} from "./test-helpers.ts";

const T = (minute: number, second = 0) =>
  `2026-12-15T09:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.000Z`;

/** Push day: bench 4 x 100 kg (PRs), rows 3 x 60 kg, curls 2 x 60 kg with no rest. */
async function pushDay(h: RelayHarness): Promise<WorkoutFixture> {
  await h.store.transaction((tx) =>
    h.writer.patchProfile(tx, { displayName: "Sam", weightUnit: "kg" }),
  );
  return seedWorkout(h.store, h.writer, {
    entries: [
      { name: "Bench Press (Barbell)", sets: 4, weightG: 100_000 },
      { name: "Bent Over Row", sets: 3, restSeconds: 90 },
      { name: "Curl", sets: 2, restSeconds: 0 },
    ],
  });
}

async function started(h: RelayHarness): Promise<WorkoutFixture> {
  const fx = await pushDay(h);
  await h.relay.start();
  return fx;
}

function setRow(h: RelayHarness, setId: string) {
  return h.store.listSets().find((s) => s.id === setId);
}

function opsFor(h: RelayHarness, rowId: string) {
  return h.store.getOutbox().filter((op) => op.rowId === rowId);
}

function handledIds(state: WatchStatePayload): string[] {
  return state.handled.map((r) => r.msgId);
}

/**
 * Every relay scenario. Runs on MemorySyncStore (relay.test.ts) and on SQLite
 * (src/sqlite/watch-relay.node.test.ts).
 */
export function defineRelaySuite(create: () => Promise<RelayTestStore>): void {
  const harness = async (overrides: Partial<WatchRelayOptions> = {}) =>
    createHarness(await create(), overrides);

  describe("state publisher", () => {
    it("publishes the idle state on start when no workout runs", async () => {
      const h = await harness();
      await h.relay.start();
      expect(h.transport.lastState).toEqual({
        v: 1,
        phoneMaxV: 1,
        workoutId: null,
        title: null,
        startedAt: null,
        weightUnit: "kg",
        upcoming: [],
        restEndsAt: null,
        lastPr: null,
        handled: [],
      });
    });

    it("builds the state message with the spec's fields, order and set numbering", async () => {
      const h = await harness();
      const fx = await pushDay(h);
      await h.store.transaction((tx) =>
        h.writer.patchProfile(tx, { weightUnit: "lb" }),
      );
      await h.store.transaction(async (tx) => {
        await h.actions.completeSet(tx, S(fx, 0, 0), T(5));
        await h.actions.completeSet(tx, S(fx, 0, 1), T(8));
      });
      await h.relay.start();
      const s = h.transport.lastState;
      expect(Object.keys(s)).toEqual([
        "v",
        "phoneMaxV",
        "workoutId",
        "title",
        "startedAt",
        "weightUnit",
        "upcoming",
        "restEndsAt",
        "lastPr",
        "handled",
      ]);
      expect(s.workoutId).toBe(fx.workoutId);
      expect(s.title).toBe("Push");
      expect(s.startedAt).toBe("2026-12-15T09:00:00.000Z");
      expect(s.weightUnit).toBe("lb");
      expect(s.upcoming).toHaveLength(7);
      expect(s.upcoming[0]).toEqual({
        setId: S(fx, 0, 2),
        entryId: fx.entryIds[0],
        exerciseName: "Bench Press (Barbell)",
        setNumber: 3,
        setCount: 4,
        type: "normal",
        weightG: 100_000,
        reps: 8,
        weightFromPrevious: false,
        repsFromPrevious: false,
        durationS: null,
        durationFromPrevious: false,
        distanceM: null,
        restSeconds: 120,
      });
      expect(Object.keys(nth(s.upcoming, 0))).toEqual([
        "setId",
        "entryId",
        "exerciseName",
        "setNumber",
        "setCount",
        "type",
        "weightG",
        "reps",
        "weightFromPrevious",
        "repsFromPrevious",
        "durationS",
        "durationFromPrevious",
        "distanceM",
        "restSeconds",
      ]);
      expect(s.upcoming.map((u) => [u.exerciseName, u.setNumber])).toEqual([
        ["Bench Press (Barbell)", 3],
        ["Bench Press (Barbell)", 4],
        ["Bent Over Row", 1],
        ["Bent Over Row", 2],
        ["Bent Over Row", 3],
        ["Curl", 1],
        ["Curl", 2],
      ]);
      expect(s.restEndsAt).toBe("2026-12-15T09:10:00.000Z");
      expect(s.lastPr).toEqual({ setId: S(fx, 0, 1), kinds: ["weight"] });
    });

    it("caps upcoming at 10, skips done sets mid-entry, and empties when all are done", async () => {
      const h = await harness();
      const fx = await seedWorkout(h.store, h.writer, {
        entries: [
          { name: "Squat", sets: 6 },
          { name: "Lunge", sets: 6 },
        ],
      });
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 1), T(3)),
      );
      await h.relay.start();
      const ids = h.transport.lastState.upcoming.map((u) => u.setId);
      expect(ids).toHaveLength(10);
      expect(ids[0]).toBe(S(fx, 0, 0));
      expect(ids).not.toContain(S(fx, 0, 1));
      expect(ids.at(-1)).toBe(S(fx, 1, 4));

      await h.store.transaction(async (tx) => {
        for (const s of fx.setIds.flat())
          await h.actions.completeSet(tx, s, T(20));
      });
      await h.relay.publishNow();
      expect(h.transport.lastState.upcoming).toEqual([]);
      expect(h.transport.lastState.restEndsAt).toBeNull();
      expect(h.transport.lastState.workoutId).toBe(fx.workoutId);
    });

    it("restEndsAt follows the latest completedAt, not position, and is null without rest", async () => {
      const h = await harness();
      const fx = await pushDay(h);
      await h.store.transaction(async (tx) => {
        await h.actions.completeSet(tx, S(fx, 1, 0), T(10)); // rows, 90 s
        await h.actions.completeSet(tx, S(fx, 0, 0), T(4)); // bench, earlier
      });
      await h.relay.start();
      expect(h.transport.lastState.restEndsAt).toBe(T(11, 30));
      expect(h.transport.lastState.lastPr?.setId).toBe(S(fx, 0, 0));

      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 2, 0), T(12)),
      );
      await h.relay.publishNow();
      expect(h.transport.lastState.restEndsAt).toBeNull();
    });

    it("uses the injected name resolver and falls back to a generic name", async () => {
      const h = await harness({
        resolveExerciseName: async (_tx, exerciseId) =>
          exerciseId === id(0xe0, 1) ? "Library Bench" : null,
      });
      const fx = await seedWorkout(h.store, h.writer, {
        entries: [
          { name: "x", sets: 1 },
          { name: "y", sets: 1 },
        ],
      });
      await h.relay.start();
      expect(h.transport.lastState.upcoming.map((u) => u.exerciseName)).toEqual(
        ["Library Bench", "Exercise"],
      );
      expect(fx.setIds).toHaveLength(2);
    });

    it("picks the newest unfinished workout of the user, never a friend's", async () => {
      const h = await harness();
      await h.store.transaction(async (tx) => {
        await tx.upsertWorkout({
          id: id(9, 0),
          ownerId: RIA,
          updatedAt: null,
          title: "Ria legs",
          notes: null,
          startedAt: "2026-12-15T10:00:00.000Z",
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
      });
      const old = await seedWorkout(h.store, h.writer, {
        group: 2,
        title: "Old",
        startedAt: "2026-12-14T09:00:00.000Z",
        entries: [{ name: "a", sets: 1 }],
      });
      const fx = await seedWorkout(h.store, h.writer, {
        entries: [{ name: "a", sets: 1 }],
      });
      await h.relay.start();
      expect(h.transport.lastState.workoutId).toBe(fx.workoutId);
      expect(old.workoutId).not.toBe(fx.workoutId);
    });

    it("coalesces changes into one write per frame and skips identical writes", async () => {
      const h = await harness();
      const fx = await started(h);
      const puts = () => h.transport.states.length;
      const before = puts();

      // Phone taps three sets in quick succession.
      for (const s of nth(fx.setIds, 0).slice(0, 3)) {
        await h.store.transaction((tx) => h.actions.completeSet(tx, s, T(5)));
        h.relay.notifyChanged();
      }
      expect(puts()).toBe(before);
      await h.scheduler.advanceBy(15);
      expect(puts()).toBe(before);
      await h.scheduler.advanceBy(1);
      await h.relay.idle();
      expect(puts()).toBe(before + 1);
      expect(nth(h.transport.lastState.upcoming, 0).setId).toBe(S(fx, 0, 3));

      // Nothing changed: no write.
      h.relay.notifyChanged();
      await h.scheduler.advanceBy(16);
      await h.relay.idle();
      expect(puts()).toBe(before + 1);
    });

    it("a change during an in-flight write schedules another write", async () => {
      const h = await harness();
      const fx = await started(h);
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const realPut = h.transport.putState.bind(h.transport);
      let first = true;
      h.transport.putState = async (json) => {
        if (first) {
          first = false;
          await gate;
        }
        return realPut(json);
      };

      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 0), T(5)),
      );
      h.relay.notifyChanged();
      await h.scheduler.advanceBy(16);
      // The write is blocked. The phone taps again.
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 1), T(6)),
      );
      h.relay.notifyChanged();
      release();
      await h.relay.idle();
      await h.scheduler.advanceBy(16);
      await h.relay.idle();
      expect(nth(h.transport.lastState.upcoming, 0).setId).toBe(S(fx, 0, 2));
    });

    it("republishes on reconnect even when nothing changed, and handles queued commands", async () => {
      const h = await harness();
      const fx = await started(h);
      const n = h.transport.states.length;
      h.transport.setConnected(false);
      // A tap made while disconnected lands in the Data Layer when the link returns, with no event.
      h.transport.put(h.watch.done(fx.workoutId, S(fx, 0, 0), T(5)));
      h.transport.setConnected(true);
      await h.relay.idle();
      expect(h.transport.states.length).toBeGreaterThanOrEqual(n + 1);
      expect(setRow(h, S(fx, 0, 0))?.completedAt).toBe(T(5));
      expect(h.transport.items.size).toBe(0);

      const m = h.transport.states.length;
      h.transport.setConnected(true);
      await h.relay.idle();
      expect(h.transport.states.length).toBe(m + 1);
      expect(h.transport.states.at(-1)).toEqual(h.transport.states.at(-2));
    });

    it("stays under the Data Layer item limit in the worst case", async () => {
      const h = await harness();
      // U+0001 is escaped as \u0001 in JSON: 6 bytes per character, the most a string can cost.
      const longName = "\u0001".repeat(100);
      await seedWorkout(h.store, h.writer, {
        title: longName,
        entries: Array.from({ length: 12 }, () => ({
          name: longName,
          sets: 1,
        })),
      });
      await h.store.transaction(async (tx) => {
        for (let i = 0; i < WATCH_HANDLED_LIMIT; i++) {
          await tx.insertWatchInboxEntry(
            {
              msgId: id(0xaa, i),
              setId: id(0xbb, i),
              side: null,
              ok: false,
              reason: "workout_finished",
              handledAt: 0,
            },
            WATCH_INBOX_LIMIT,
          );
        }
      });
      await h.relay.start();
      const s = h.transport.lastState;
      expect(s.handled).toHaveLength(WATCH_HANDLED_LIMIT);
      const bytes = utf8ByteLength(JSON.stringify(s));
      expect(bytes).toBeLessThan(20 * 1024);
      expect(bytes).toBeLessThan(WATCH_STATE_MAX_BYTES);
    });

    it("encodeWatchState drops the oldest handled results if a state is ever too big", () => {
      const state: WatchStatePayload = {
        v: 1,
        phoneMaxV: 1,
        workoutId: null,
        title: null,
        startedAt: null,
        weightUnit: "kg",
        upcoming: [],
        restEndsAt: null,
        lastPr: null,
        handled: Array.from({ length: 10 }, (_, i) => ({
          msgId: id(1, i),
          ok: true as const,
        })),
      };
      const full = encodeWatchState(state);
      const trimmed = JSON.parse(
        encodeWatchState(state, full.length - 10),
      ) as WatchStatePayload;
      expect(trimmed.handled.map((h) => h.msgId)).toEqual(
        state.handled.slice(1).map((h) => h.msgId),
      );
      expect(() => encodeWatchState(state, 50)).toThrow(
        /over the 50-byte limit/,
      );
    });

    it("resolves routine rest, picked rest, default rest, and Off in phone priority order", async () => {
      const benchEx = id(0xe0, 1);
      const rowEx = id(0xe0, 2);
      const raiseEx = id(0xe0, 4);
      const shrugEx = id(0xe0, 5);
      const h = await harness({
        restPreferences: {
          on: true,
          defaultSeconds: 150,
          exercises: {
            [benchEx]: 180,
            [rowEx]: 180,
            [raiseEx]: 0,
            [shrugEx]: 180,
          },
        },
      });
      const fx = await seedWorkout(h.store, h.writer, {
        entries: [
          { name: "Bench", sets: 2, restSeconds: 120 }, // routine wins over pick & default
          { name: "Row", sets: 2, restSeconds: null }, // pick wins over default
          { name: "Curl", sets: 2, restSeconds: null }, // Settings default
          { name: "Raise", sets: 2, restSeconds: null }, // picked Off
          { name: "Shrug", sets: 2, restSeconds: 0 }, // routine Off wins over pick
        ],
      });
      await h.relay.start();

      const restByEntry = (entryIndex: number) =>
        h.transport.lastState.upcoming.find(
          (u) => u.entryId === fx.entryIds[entryIndex],
        )?.restSeconds;
      expect(restByEntry(0)).toBe(120);
      expect(restByEntry(1)).toBe(180);
      expect(restByEntry(2)).toBe(150);
      expect(restByEntry(3)).toBeNull();
      expect(restByEntry(4)).toBeNull();

      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 0), T(10)),
      );
      await h.relay.publishNow();
      expect(h.transport.lastState.restEndsAt).toBe(T(12, 0));

      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 1, 0), T(13)),
      );
      await h.relay.publishNow();
      expect(h.transport.lastState.restEndsAt).toBe(T(16, 0));

      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 2, 0), T(17)),
      );
      await h.relay.publishNow();
      expect(h.transport.lastState.restEndsAt).toBe(T(19, 30));

      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 3, 0), T(20)),
      );
      await h.relay.publishNow();
      expect(h.transport.lastState.restEndsAt).toBeNull();

      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 4, 0), T(21)),
      );
      await h.relay.publishNow();
      expect(h.transport.lastState.restEndsAt).toBeNull();
    });

    it("falls back to the 90 s default when no rest preferences are passed", async () => {
      const h = await harness();
      const fx = await seedWorkout(h.store, h.writer, {
        entries: [{ name: "Curl", sets: 2, restSeconds: null }],
      });
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 0), T(10)),
      );
      await h.relay.start();
      expect(nth(h.transport.lastState.upcoming, 0).restSeconds).toBe(90);
      expect(h.transport.lastState.restEndsAt).toBe(T(11, 30));
    });

    it("respects Start after each set off and restores rest when turned back on", async () => {
      const ex = id(0xe0, 1);
      const h = await harness({
        restPreferences: {
          on: false,
          defaultSeconds: 150,
          exercises: { [ex]: 180 },
        },
      });
      const fx = await seedWorkout(h.store, h.writer, {
        entries: [
          { name: "Bench", sets: 2, restSeconds: 120 },
          { name: "Curl", sets: 2, restSeconds: null },
        ],
      });
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 0), T(10)),
      );
      await h.relay.start();
      expect(h.transport.lastState.upcoming.map((u) => u.restSeconds)).toEqual([
        null,
        null,
        null,
      ]);
      expect(h.transport.lastState.restEndsAt).toBeNull();

      h.relay.setRestPreferences({
        on: true,
        defaultSeconds: 150,
        exercises: { [ex]: 180 },
      });
      await h.scheduler.advanceBy(16);
      await h.relay.idle();
      expect(h.transport.lastState.upcoming.map((u) => u.restSeconds)).toEqual([
        120, 150, 150,
      ]);
      expect(h.transport.lastState.restEndsAt).toBe(T(12, 0));

      // Turning Start after each set off mid-workout clears rest on the watch.
      h.relay.setRestPreferences({
        on: false,
        defaultSeconds: 150,
        exercises: { [ex]: 180 },
      });
      await h.scheduler.advanceBy(16);
      await h.relay.idle();
      expect(h.transport.lastState.upcoming.map((u) => u.restSeconds)).toEqual([
        null,
        null,
        null,
      ]);
      expect(h.transport.lastState.restEndsAt).toBeNull();
    });

    it("rests after drop groups in any order and never after a warm-up group, matching the phone", async () => {
      const ex = id(0xe0, 1);
      const h = await harness({
        restPreferences: {
          on: true,
          defaultSeconds: 90,
          exercises: { [ex]: 180 },
        },
      });
      // [warmup, drop, normal, drop, normal, drop, normal]
      const fx = await seedWorkout(h.store, h.writer, {
        entries: [{ name: "Curl", sets: 7, restSeconds: null }],
      });
      await h.store.transaction(async (tx) => {
        await h.writer.patchSet(tx, S(fx, 0, 0), { type: "warmup" });
        await h.writer.patchSet(tx, S(fx, 0, 1), { type: "drop" });
        await h.writer.patchSet(tx, S(fx, 0, 3), { type: "drop" });
        await h.writer.patchSet(tx, S(fx, 0, 5), { type: "drop" });
      });
      await h.relay.start();
      // Lookahead assumes earlier sets in upcoming are completed in order: the last drop in an
      // open group carries the rest so offline watch taps still rest; warm-up groups never rest.
      expect(h.transport.lastState.upcoming.map((u) => u.restSeconds)).toEqual([
        null,
        null,
        null,
        180,
        null,
        180,
        180,
      ]);

      // Warm-up group: neither the warm-up nor its drop rests.
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 0), T(5)),
      );
      await h.relay.publishNow();
      expect(h.transport.lastState.restEndsAt).toBeNull();
      expect(nth(h.transport.lastState.upcoming, 0).restSeconds).toBeNull();

      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 1), T(6)),
      );
      await h.relay.publishNow();
      expect(h.transport.lastState.restEndsAt).toBeNull();

      // [normal, drop] logged in order: normal waits for its drop, then drop rests.
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 2), T(8)),
      );
      await h.relay.publishNow();
      expect(h.transport.lastState.restEndsAt).toBeNull();
      expect(nth(h.transport.lastState.upcoming, 0).restSeconds).toBe(180);

      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 3), T(10)),
      );
      await h.relay.publishNow();
      expect(h.transport.lastState.restEndsAt).toBe(T(13, 0));

      // [normal, drop] logged drop-first: drop waits for normal, then normal rests.
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 5), T(14)),
      );
      await h.relay.publishNow();
      expect(h.transport.lastState.restEndsAt).toBeNull();
      expect(nth(h.transport.lastState.upcoming, 0).restSeconds).toBe(180);

      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 4), T(15)),
      );
      await h.relay.publishNow();
      expect(h.transport.lastState.restEndsAt).toBe(T(18, 0));
    });

    it("sends a new state when a pick or the default changes after a set is logged", async () => {
      const ex = id(0xe0, 1);
      const otherEx = id(0xe0, 9);
      const h = await harness({
        restPreferences: { on: true, defaultSeconds: 90, exercises: {} },
      });
      const fx = await seedWorkout(h.store, h.writer, {
        entries: [{ name: "Curl", sets: 2, restSeconds: null }],
      });
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 0), T(10)),
      );
      await h.relay.start();
      expect(nth(h.transport.lastState.upcoming, 0).restSeconds).toBe(90);
      expect(h.transport.lastState.restEndsAt).toBe(T(11, 30));
      const putsAfterStart = h.transport.states.length;

      // Pick 3:00 during the workout after set 1 is already logged.
      h.relay.setRestPreferences({
        on: true,
        defaultSeconds: 90,
        exercises: { [ex]: 180 },
      });
      await h.scheduler.advanceBy(16);
      await h.relay.idle();
      expect(h.transport.states.length).toBe(putsAfterStart + 1);
      expect(nth(h.transport.lastState.upcoming, 0).restSeconds).toBe(180);
      expect(h.transport.lastState.restEndsAt).toBe(T(13, 0));

      // Pick Off.
      h.relay.setRestPreferences({
        on: true,
        defaultSeconds: 90,
        exercises: { [ex]: 0 },
      });
      await h.scheduler.advanceBy(16);
      await h.relay.idle();
      expect(h.transport.states.length).toBe(putsAfterStart + 2);
      expect(nth(h.transport.lastState.upcoming, 0).restSeconds).toBeNull();
      expect(h.transport.lastState.restEndsAt).toBeNull();

      // Drop the pick and change the Settings default to 2:30.
      h.relay.setRestPreferences({
        on: true,
        defaultSeconds: 150,
        exercises: {},
      });
      await h.scheduler.advanceBy(16);
      await h.relay.idle();
      expect(h.transport.states.length).toBe(putsAfterStart + 3);
      expect(nth(h.transport.lastState.upcoming, 0).restSeconds).toBe(150);
      expect(h.transport.lastState.restEndsAt).toBe(T(12, 30));

      // Changing an unrelated exercise leaves the state bytes identical, so nothing is written.
      h.relay.setRestPreferences({
        on: true,
        defaultSeconds: 150,
        exercises: { [otherEx]: 60 },
      });
      await h.scheduler.advanceBy(16);
      await h.relay.idle();
      expect(h.transport.states.length).toBe(putsAfterStart + 3);
    });

    it("setRestPreferences before start takes effect on start without publishing early", async () => {
      const ex = id(0xe0, 1);
      const h = await harness();
      await seedWorkout(h.store, h.writer, {
        entries: [{ name: "Curl", sets: 2, restSeconds: null }],
      });
      const exercises: Record<string, number> = { [ex]: 180 };
      h.relay.setRestPreferences({ on: true, defaultSeconds: 90, exercises });
      exercises[ex] = 30;
      await h.scheduler.advanceBy(100);
      await h.relay.idle();
      expect(h.transport.states).toHaveLength(0);

      await h.relay.start();
      expect(nth(h.transport.lastState.upcoming, 0).restSeconds).toBe(180);

      // After stop, updates are kept but do not publish until start is called again.
      const putsBeforeStop = h.transport.states.length;
      h.relay.stop();
      h.relay.setRestPreferences({
        on: true,
        defaultSeconds: 90,
        exercises: { [ex]: 240 },
      });
      await h.scheduler.advanceBy(100);
      await h.relay.idle();
      expect(h.transport.states.length).toBe(putsBeforeStop);

      await h.relay.start();
      expect(nth(h.transport.lastState.upcoming, 0).restSeconds).toBe(240);
    });
  });

  describe("command handler", () => {
    it("a watch tap writes the set and one outbox op in one transaction, then acks before deleting", async () => {
      const h = await harness();
      const fx = await started(h);
      const s1 = S(fx, 0, 0);
      const cmd = h.watch.done(fx.workoutId, s1, "2026-12-15T09:12:30.512Z");
      const item = h.transport.put(cmd);
      const logStart = h.transport.log.length;
      h.transport.deliver(item);
      await h.relay.idle();

      const row = must(setRow(h, s1));
      expect(row.completedAt).toBe("2026-12-15T09:12:30.512Z");
      expect(row.prKinds).toEqual(["weight"]);
      expect(row.reps).toBe(8);
      const ops = opsFor(h, s1);
      expect(ops).toHaveLength(2); // create + done
      expect(nth(ops, 1).fields).toEqual({
        completedAt: "2026-12-15T09:12:30.512Z",
        prKinds: ["weight"],
      });
      expect(h.store.getWatchInbox()).toMatchObject([
        { msgId: cmd.msgId, setId: s1, ok: true, reason: null },
      ]);

      const after = h.transport.log.slice(logStart);
      expect(after.map((e) => e.op)).toEqual(["put", "delete"]);
      const state = h.transport.lastState;
      expect(state.handled).toEqual([{ msgId: cmd.msgId, ok: true }]);
      expect(nth(state.upcoming, 0).setId).toBe(S(fx, 0, 1));
      expect(state.lastPr).toEqual({ setId: s1, kinds: ["weight"] });
      expect(state.restEndsAt).toBe("2026-12-15T09:14:30.512Z");
      expect(h.transport.items.size).toBe(0);
    });

    it("writes the same row and op as a phone tap", async () => {
      const watchSide = await harness();
      const phoneSide = await harness();
      const a = await started(watchSide);
      const b = await started(phoneSide);
      const s = S(a, 1, 0);
      watchSide.transport.deliver(
        watchSide.transport.put(watchSide.watch.done(a.workoutId, s, T(9))),
      );
      await watchSide.relay.idle();
      await phoneSide.store.transaction((tx) =>
        phoneSide.actions.completeSet(tx, S(b, 1, 0), T(9)),
      );

      const strip = (h: RelayHarness) =>
        h.store
          .getOutbox()
          .map(({ opId: _o, createdAt: _c, seq: _s, ...rest }) => rest);
      expect(strip(watchSide)).toEqual(strip(phoneSide));
      expect(setRow(watchSide, s)).toEqual(setRow(phoneSide, s));

      watchSide.transport.deliver(
        watchSide.transport.put(watchSide.watch.undone(a.workoutId, s)),
      );
      await watchSide.relay.idle();
      await phoneSide.store.transaction((tx) =>
        phoneSide.actions.uncompleteSet(tx, s),
      );
      expect(strip(watchSide)).toEqual(strip(phoneSide));
      expect(setRow(watchSide, s)?.completedAt).toBeNull();
      expect(setRow(watchSide, s)?.prKinds).toEqual([]);
    });

    it("a duplicate delivery writes nothing and is acked again", async () => {
      const h = await harness();
      const fx = await started(h);
      const cmd = h.watch.done(fx.workoutId, S(fx, 0, 0), T(5));
      const item = h.transport.put(cmd);
      h.transport.deliver(item, item);
      await h.relay.idle();
      const opsAfterFirst = h.store.getOutbox().length;

      // Google Play services delivers the same item again (it was re-put by the watch).
      h.transport.put(cmd);
      h.transport.deliver(item);
      await h.relay.idle();
      expect(h.store.getOutbox()).toHaveLength(opsAfterFirst);
      expect(h.store.getWatchInbox()).toHaveLength(1);
      expect(handledIds(h.transport.lastState)).toEqual([cmd.msgId]);
      expect(h.transport.items.size).toBe(0);
      expect(
        h.events
          .filter((e) => e.type === "command_handled")
          .map((e) => e.type === "command_handled" && e.duplicate),
      ).toEqual([false, true]);
    });

    it("a crash between commit and the state write redoes the ack, not the write", async () => {
      const h = await harness();
      const fx = await started(h);
      const cmd = h.watch.done(fx.workoutId, S(fx, 0, 0), T(5));
      const item = h.transport.put(cmd);
      h.transport.failPuts = 1;
      h.transport.deliver(item);
      await h.relay.idle();
      expect(h.errors).toHaveLength(1);
      expect(h.transport.items.has(item.path)).toBe(true); // not deleted: state must go first
      const ops = h.store.getOutbox().length;

      // App restarts. The module lists /lite/v1/cmd/* and finds the item.
      h.restart();
      await h.relay.start();
      expect(h.store.getOutbox()).toHaveLength(ops);
      expect(h.transport.lastState.handled).toEqual([
        { msgId: cmd.msgId, ok: true },
      ]);
      expect(h.transport.items.size).toBe(0);
    });

    it("a crash after the state write but before delete leaves the result on the watch", async () => {
      const h = await harness();
      const fx = await started(h);
      const cmd = h.watch.done(fx.workoutId, S(fx, 0, 0), T(5));
      const item = h.transport.put(cmd);
      h.transport.failDeletes = 1;
      h.transport.deliver(item);
      await h.relay.idle();
      expect(handledIds(h.transport.lastState)).toEqual([cmd.msgId]);
      expect(h.transport.items.has(item.path)).toBe(true);

      h.restart();
      await h.relay.start();
      expect(h.transport.items.size).toBe(0);
      expect(opsFor(h, S(fx, 0, 0))).toHaveLength(2);
    });

    it("re-acks a duplicate whose result has scrolled out of the handled window", async () => {
      const h = await harness();
      const fx = await started(h);
      const old = h.watch.done(fx.workoutId, S(fx, 0, 0), T(5));
      h.transport.deliver(h.transport.put(old));
      await h.relay.idle();
      for (let i = 0; i < WATCH_HANDLED_LIMIT + 5; i++) {
        const c = h.watch.undone(fx.workoutId, S(fx, 2, 1));
        h.transport.deliver(h.transport.put(c));
      }
      await settle(h);
      expect(handledIds(h.transport.lastState)).not.toContain(old.msgId);

      h.restart();
      h.transport.put(old);
      await h.relay.start();
      const ids = handledIds(h.transport.lastState);
      expect(ids).toHaveLength(WATCH_HANDLED_LIMIT);
      expect(ids.at(-1)).toBe(old.msgId);
      // A new command afterwards goes after it, newest last.
      const next = h.watch.done(fx.workoutId, S(fx, 1, 0), T(30));
      h.transport.deliver(h.transport.put(next));
      await h.relay.idle();
      expect(handledIds(h.transport.lastState).slice(-2)).toEqual([
        old.msgId,
        next.msgId,
      ]);
    });

    it("handled keeps the newest 100 results, newest last", () => {
      const entries = Array.from({ length: 120 }, (_, i) => ({
        msgId: id(3, i),
        setId: null,
        side: null,
        ok: true,
        reason: null,
        handledAt: i,
      }));
      const out = buildHandled(entries.slice(20), []);
      expect(out).toHaveLength(100);
      expect(nth(out, 0).msgId).toBe(id(3, 20));
      expect(nth(out, -1).msgId).toBe(id(3, 119));
    });

    it("watch_inbox keeps the last 500 IDs", async () => {
      const h = await harness();
      const fx = await started(h);
      const items = Array.from({ length: WATCH_INBOX_LIMIT + 20 }, () =>
        h.transport.put(h.watch.undone(fx.workoutId, S(fx, 2, 1))),
      );
      h.transport.deliver(...items);
      await settle(h);
      expect(h.transport.items.size).toBe(0);
      const inbox = h.store.getWatchInbox();
      expect(inbox).toHaveLength(WATCH_INBOX_LIMIT);
      expect(nth(inbox, 0).msgId).toBe(JSON.parse(nth(items, 20).data).msgId);
    });

    it("set_removed when the set or its workout is gone, or the IDs don't match", async () => {
      const h = await harness();
      const fx = await started(h);
      const gone = S(fx, 0, 3);
      await h.store.transaction((tx) => h.writer.deleteRow(tx, "set", gone));
      const c1 = h.watch.done(fx.workoutId, gone, T(5));
      const c2 = h.watch.done(id(7, 0), S(fx, 0, 0), T(5)); // unknown workout
      const other = await seedWorkout(h.store, h.writer, {
        group: 4,
        startedAt: "2026-12-14T09:00:00.000Z",
        entries: [{ name: "a", sets: 1 }],
      });
      const c3 = h.watch.done(fx.workoutId, S(other, 0, 0), T(5)); // set of another workout
      h.transport.deliver(
        h.transport.put(c1),
        h.transport.put(c2),
        h.transport.put(c3),
      );
      await h.relay.idle();
      expect(h.transport.lastState.handled).toEqual([
        { msgId: c1.msgId, ok: false, reason: "set_removed" },
        { msgId: c2.msgId, ok: false, reason: "set_removed" },
        { msgId: c3.msgId, ok: false, reason: "set_removed" },
      ]);
      expect(setRow(h, S(other, 0, 0))?.completedAt).toBeNull();
      expect(h.transport.items.size).toBe(0);
    });

    it("never writes a friend's set", async () => {
      const h = await harness();
      await started(h);
      await h.store.transaction(async (tx) => {
        await tx.upsertWorkout({
          id: id(9, 0),
          ownerId: RIA,
          updatedAt: null,
          title: "Ria",
          notes: null,
          startedAt: T(0),
          finishedAt: null,
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        });
        await tx.upsertSet({
          id: id(9, 1),
          ownerId: RIA,
          workoutId: id(9, 0),
          entryId: id(9, 2),
          position: 0,
          type: "normal",
          weightG: 1,
          reps: 1,
          durationS: null,
          distanceM: null,
          rpe: null,
          completedAt: null,
          ...EVEN_SET,
          prKinds: [],
          syncError: false,
        });
      });
      const outbox = h.store.getOutbox().length;
      const c = h.watch.done(id(9, 0), id(9, 1), T(5));
      h.transport.deliver(h.transport.put(c));
      await h.relay.idle();
      expect(h.transport.lastState.handled.at(-1)).toEqual({
        msgId: c.msgId,
        ok: false,
        reason: "set_removed",
      });
      expect(h.store.getOutbox()).toHaveLength(outbox);
    });

    it("a command for an already-done set completes it again with the new time", async () => {
      const h = await harness();
      const fx = await started(h);
      const s = S(fx, 0, 0);
      await h.store.transaction((tx) => h.actions.completeSet(tx, s, T(5)));
      h.transport.deliver(h.transport.put(h.watch.done(fx.workoutId, s, T(6))));
      await h.relay.idle();
      expect(setRow(h, s)?.completedAt).toBe(T(6));
      expect(h.transport.lastState.handled.at(-1)?.ok).toBe(true);
    });

    it("leaves commands with a newer v in the Data Layer, unacked", async () => {
      const h = await harness();
      const fx = await started(h);
      const msgId = createUuidv7Generator({ now: () => 1 })();
      const item = h.transport.put({
        v: 2,
        msgId,
        t: "setEdit",
        workoutId: fx.workoutId,
        setId: S(fx, 0, 0),
        reps: 3,
      });
      h.transport.deliver(item);
      await h.relay.idle();
      expect(h.transport.items.has(item.path)).toBe(true);
      expect(h.store.getWatchInbox()).toHaveLength(0);
      expect(h.transport.lastState.handled).toEqual([]);
      expect(h.events).toContainEqual({
        type: "command_too_new",
        path: item.path,
        v: 2,
      });
    });

    it("acks unusable commands as invalid and deletes them; drops ones without an ID", async () => {
      const h = await harness();
      const fx = await started(h);
      const s = S(fx, 0, 0);
      const gen = createUuidv7Generator({ now: () => h.scheduler.nowMs });
      const m1 = gen();
      const m2 = gen();
      const m3 = gen();
      const m4 = gen();
      const m4Path = gen();
      const items = [
        { path: `/lite/v1/cmd/${m1}`, data: "{not json" },
        h.transport.put({
          v: 1,
          msgId: m2,
          t: "setSkip",
          workoutId: fx.workoutId,
          setId: s,
        }),
        h.transport.put({
          v: 1,
          msgId: m3,
          t: "setDone",
          workoutId: fx.workoutId,
          setId: s,
          completedAt: "yesterday",
        }),
        h.transport.put(
          {
            v: 1,
            msgId: m4,
            t: "setDone",
            workoutId: fx.workoutId,
            setId: s,
            completedAt: T(5),
          },
          `/lite/v1/cmd/${m4Path}`,
        ),
        { path: "/lite/v1/cmd/garbage", data: "{}" },
      ];
      h.transport.items.set(nth(items, 0).path, nth(items, 0).data);
      h.transport.items.set(nth(items, 4).path, nth(items, 4).data);
      h.transport.deliver(...items);
      await h.relay.idle();
      expect(h.transport.lastState.handled).toEqual([
        { msgId: m1, ok: false, reason: "invalid" },
        { msgId: m2, ok: false, reason: "invalid" },
        { msgId: m3, ok: false, reason: "invalid" },
        { msgId: m4Path, ok: false, reason: "invalid" },
      ]);
      expect(h.transport.items.size).toBe(0);
      expect(setRow(h, s)?.completedAt).toBeNull();
      // The body's msgId was not recorded, so the real m4 still applies.
      h.transport.deliver(
        h.transport.put({
          v: 1,
          msgId: m4,
          t: "setDone",
          workoutId: fx.workoutId,
          setId: s,
          completedAt: T(5),
        }),
      );
      await h.relay.idle();
      expect(setRow(h, s)?.completedAt).toBe(T(5));
      expect(h.events).toContainEqual({
        type: "command_dropped",
        path: "/lite/v1/cmd/garbage",
        why: "v",
      });
    });

    it("an invalid command never shadows an older real command for the same set", async () => {
      const h = await harness();
      const fx = await started(h);
      const s = S(fx, 0, 0);
      const real = h.watch.done(fx.workoutId, s, T(5));
      const broken = {
        ...h.watch.done(fx.workoutId, s, T(6)),
        completedAt: "nope",
      };
      h.transport.deliver(h.transport.put(broken));
      await h.relay.idle();
      h.transport.deliver(h.transport.put(real));
      await h.relay.idle();
      expect(setRow(h, s)?.completedAt).toBe(T(5));
    });

    it("a failing transaction commits nothing, keeps the item, and retries on the next drain", async () => {
      const h = await harness();
      const fx = await started(h);
      const s = S(fx, 0, 0);
      let fail = true;
      const realComplete = h.actions.completeSet;
      h.actions.completeSet = async (tx, setId, at) => {
        await realComplete(tx, setId, at);
        if (fail) throw new Error("SQLITE_BUSY");
      };
      const outbox = h.store.getOutbox().length;
      const cmd = h.watch.done(fx.workoutId, s, T(5));
      h.transport.deliver(h.transport.put(cmd));
      await h.relay.idle();
      expect(h.store.getOutbox()).toHaveLength(outbox);
      expect(setRow(h, s)?.completedAt).toBeNull();
      expect(h.store.getWatchInbox()).toHaveLength(0);
      expect(h.transport.items.size).toBe(1);
      expect(h.errors.map((e) => e.where)).toEqual([`command ${cmd.msgId}`]);

      fail = false;
      await h.relay.resync();
      expect(setRow(h, s)?.completedAt).toBe(T(5));
      expect(h.store.getOutbox()).toHaveLength(outbox + 1);
      expect(h.transport.items.size).toBe(0);
    });

    it("handles commands in msgId order regardless of delivery order", async () => {
      const h = await harness();
      const fx = await started(h);
      const cmds = fx.setIds
        .flat()
        .slice(0, 6)
        .map((s, i) => h.watch.done(fx.workoutId, s, T(10 + i)));
      const items = cmds.map((c) => h.transport.put(c));
      h.transport.deliver(...[...items].reverse());
      await h.relay.idle();
      const doneOps = h.store
        .getOutbox()
        .filter(
          (op) =>
            op.fields &&
            "completedAt" in op.fields &&
            op.fields.completedAt !== null &&
            Object.keys(op.fields).length === 2,
        );
      expect(doneOps.map((op) => op.rowId)).toEqual(cmds.map((c) => c.setId));
      expect(handledIds(h.transport.lastState)).toEqual(
        cmds.map((c) => c.msgId),
      );
    });

    it("commands that arrive while a batch runs are handled after it", async () => {
      const h = await harness();
      const fx = await started(h);
      const a = h.watch.done(fx.workoutId, S(fx, 0, 0), T(5));
      const b = h.watch.done(fx.workoutId, S(fx, 0, 1), T(6));
      const p1 = h.relay.handleCommands([h.transport.put(a)]);
      const p2 = h.relay.handleCommands([h.transport.put(b)]);
      await Promise.all([p1, p2]);
      await h.relay.idle();
      expect(handledIds(h.transport.lastState)).toEqual([a.msgId, b.msgId]);
      expect(h.transport.items.size).toBe(0);
    });

    it("a command handled with no workout running still reaches the watch in the idle state", async () => {
      const h = await harness();
      await h.relay.start();
      const cmd = h.watch.done(id(5, 0), id(5, 1), T(5));
      h.transport.deliver(h.transport.put(cmd));
      await h.relay.idle();
      expect(h.transport.lastState.workoutId).toBeNull();
      expect(h.transport.lastState.handled).toEqual([
        { msgId: cmd.msgId, ok: false, reason: "set_removed" },
      ]);
    });

    it("works while the phone is offline: the op waits in the outbox like any other", async () => {
      // The relay never touches the network. This is example 2 up to the push.
      const h = await harness();
      const fx = await started(h);
      const before = h.store.getOutbox().length;
      h.transport.deliver(
        h.transport.put(
          h.watch.done(fx.workoutId, S(fx, 0, 0), "2026-12-15T09:14:30.512Z"),
        ),
      );
      await h.relay.idle();
      const out = h.store.getOutbox();
      expect(out).toHaveLength(before + 1);
      expect(out.at(-1)).toMatchObject({
        entity: "set",
        rowId: S(fx, 0, 0),
        kind: "upsert",
        fields: {
          completedAt: "2026-12-15T09:14:30.512Z",
          prKinds: ["weight"],
        },
        parentWorkoutId: fx.workoutId,
      });
    });
  });

  describe("races between phone and watch", () => {
    it("watch taps done, phone edits reps before it arrives: the phone's reps stay", async () => {
      const h = await harness();
      const fx = await started(h);
      const s = S(fx, 0, 0);
      const cmd = h.watch.done(fx.workoutId, s, T(5));
      const item = h.transport.put(cmd); // in transit
      await h.store.transaction((tx) =>
        h.writer.patchSet(tx, s, { reps: 3, weightG: 105_000 }),
      );
      h.relay.notifyChanged();
      h.transport.deliver(item);
      await h.relay.idle();
      const row = must(setRow(h, s));
      expect(row.reps).toBe(3);
      expect(row.weightG).toBe(105_000);
      expect(row.completedAt).toBe(T(5));
      expect(nth(opsFor(h, s), -1).fields).toEqual({
        completedAt: T(5),
        prKinds: ["weight"],
      });
    });

    it("watch and phone both tap done on the same set: the later write wins", async () => {
      const h = await harness();
      const fx = await started(h);
      const s = S(fx, 0, 0);
      const item = h.transport.put(
        h.watch.done(fx.workoutId, s, "2026-12-15T09:05:00.100Z"),
      );
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, s, "2026-12-15T09:05:00.400Z"),
      );
      h.transport.deliver(item);
      await h.relay.idle();
      expect(setRow(h, s)?.completedAt).toBe("2026-12-15T09:05:00.100Z");
      const done = opsFor(h, s).filter((op) => op.fields?.completedAt);
      expect(done).toHaveLength(2);
      expect(setRow(h, s)?.reps).toBe(8);
    });

    it("watch taps set 3 while the phone has moved on: set 3 completes, not the current one", async () => {
      const h = await harness();
      const fx = await started(h);
      await h.store.transaction(async (tx) => {
        await h.actions.completeSet(tx, S(fx, 0, 0), T(1));
        await h.actions.completeSet(tx, S(fx, 0, 1), T(2));
        await h.actions.completeSet(tx, S(fx, 0, 3), T(4)); // phone skipped ahead
      });
      h.relay.notifyChanged();
      h.transport.deliver(
        h.transport.put(h.watch.done(fx.workoutId, S(fx, 0, 2), T(5))),
      );
      await h.relay.idle();
      expect(setRow(h, S(fx, 0, 2))?.completedAt).toBe(T(5));
      expect(setRow(h, S(fx, 1, 0))?.completedAt).toBeNull();
      expect(nth(h.transport.lastState.upcoming, 0).setId).toBe(S(fx, 1, 0));
    });

    describe("watch taps done then undone while disconnected", () => {
      it("both arrive together in reverse order: run in msgId order, set ends undone", async () => {
        const h = await harness();
        const fx = await started(h);
        const s = S(fx, 0, 0);
        const done = h.watch.done(fx.workoutId, s, T(5));
        const undone = h.watch.undone(fx.workoutId, s);
        h.transport.deliver(h.transport.put(undone), h.transport.put(done));
        await h.relay.idle();
        expect(setRow(h, s)?.completedAt).toBeNull();
        expect(handledIds(h.transport.lastState)).toEqual([
          done.msgId,
          undone.msgId,
        ]);
      });

      it("undone arrives first and applies; the late done is acked ok and writes nothing", async () => {
        const h = await harness();
        const fx = await started(h);
        const s = S(fx, 0, 0);
        const done = h.watch.done(fx.workoutId, s, T(5));
        const undone = h.watch.undone(fx.workoutId, s);
        h.transport.deliver(h.transport.put(undone));
        await h.relay.idle();
        const ops = opsFor(h, s).length;
        h.transport.deliver(h.transport.put(done));
        await h.relay.idle();
        expect(setRow(h, s)?.completedAt).toBeNull();
        expect(opsFor(h, s)).toHaveLength(ops);
        expect(h.transport.lastState.handled).toEqual([
          { msgId: undone.msgId, ok: true },
          { msgId: done.msgId, ok: true },
        ]);
        expect(h.transport.items.size).toBe(0);
      });

      it("a late command for one set does not block an older command for another set", async () => {
        const h = await harness();
        const fx = await started(h);
        const a = h.watch.done(fx.workoutId, S(fx, 0, 0), T(5));
        const b = h.watch.done(fx.workoutId, S(fx, 0, 1), T(6));
        h.transport.deliver(h.transport.put(b));
        await h.relay.idle();
        h.transport.deliver(h.transport.put(a));
        await h.relay.idle();
        expect(setRow(h, S(fx, 0, 0))?.completedAt).toBe(T(5));
      });
    });

    it("a pull that edits the active workout republishes after notifyChanged", async () => {
      const h = await harness();
      const fx = await started(h);
      // Simulates applyPullPageInTx bringing in an edit from the user's other device.
      await h.store.transaction(async (tx) => {
        const row = await tx.getSet(S(fx, 0, 0));
        await tx.upsertSet({ ...must(row), weightG: 102_500 });
      });
      h.relay.notifyChanged();
      await h.scheduler.advanceBy(16);
      await h.relay.idle();
      expect(nth(h.transport.lastState.upcoming, 0).weightG).toBe(102_500);
    });
  });

  describe("split sets", () => {
    /** Rows are split with nothing logged: 60 kg x 8 on the left, 50 x 6 on the right. */
    async function split(h: RelayHarness) {
      const fx = await pushDay(h);
      const rows = [S(fx, 1, 0), S(fx, 1, 1), S(fx, 1, 2)];
      await h.store.transaction(async (tx) => {
        for (const n of [0, 1, 2, 3])
          await h.writer.deleteRow(tx, "set", S(fx, 0, n));
        for (const setId of rows)
          await h.writer.patchSet(tx, setId, {
            side: "left",
            otherWeightG: 50_000,
            otherReps: 6,
          });
      });
      await h.relay.start();
      const send = async (command: WatchCommandPayload) => {
        h.transport.deliver(h.transport.put(command));
        await settle(h);
        return must(
          h.transport.lastState.handled.find((r) => r.msgId === command.msgId),
          "result",
        );
      };
      /** `[set number, side]` of the rows still to do. */
      const upcoming = () =>
        h.transport.lastState.upcoming
          .filter((u) => u.entryId === fx.entryIds[1])
          .map((u) => [u.setNumber, u.side]);
      return { fx, rows, send, upcoming };
    }

    it("shows one side at a time and alternates", async () => {
      const h = await harness();
      const { fx, rows, send, upcoming } = await split(h);
      const [first, second] = [nth(rows, 0), nth(rows, 1)];
      expect(upcoming()).toEqual([
        [1, "left"],
        [2, "left"],
        [3, "left"],
      ]);
      expect(h.transport.lastState.upcoming[0]).toMatchObject({
        weightG: 60_000,
        reps: 8,
      });

      expect(
        await send(h.watch.done(fx.workoutId, first, T(10), "left")),
      ).toMatchObject({ ok: true });
      expect(setRow(h, first)).toMatchObject({
        side: "left",
        completedAt: T(10),
        otherCompletedAt: null,
      });
      expect(upcoming()[0]).toEqual([1, "right"]);
      expect(h.transport.lastState.upcoming[0]).toMatchObject({
        weightG: 50_000,
        reps: 6,
      });

      await send(h.watch.done(fx.workoutId, first, T(11), "right"));
      expect(setRow(h, first)?.otherCompletedAt).toBe(T(11));
      expect(upcoming()).toEqual([
        [2, "left"],
        [3, "left"],
      ]);

      // The right can go first.
      await send(h.watch.done(fx.workoutId, second, T(13), "right"));
      expect(setRow(h, second)).toMatchObject({
        side: "right",
        weightG: 50_000,
        completedAt: T(13),
        otherWeightG: 60_000,
        otherCompletedAt: null,
      });
    });

    it("gives each side its own rest", async () => {
      const h = await harness();
      const { fx, rows, send } = await split(h);
      const first = nth(rows, 0);
      await send(h.watch.done(fx.workoutId, first, T(10), "left"));
      // The right hasn't worked yet, so only the left rests.
      expect(h.transport.lastState).toMatchObject({
        restEndsAt: null,
        otherRestEndsAt: T(11, 30),
      });
      await send(h.watch.done(fx.workoutId, first, T(11), "right"));
      expect(h.transport.lastState).toMatchObject({
        restEndsAt: T(11, 30),
        otherRestEndsAt: T(12, 30),
      });
    });

    it("rests between the sides of a set with a drop, and not before the drop", async () => {
      const h = await harness();
      const { fx, rows, send } = await split(h);
      const [first, drop] = [nth(rows, 0), nth(rows, 1)];
      await h.store.transaction((tx) =>
        h.writer.patchSet(tx, drop, { ...EVEN_SET, type: "drop" }),
      );
      h.relay.notifyChanged();
      await settle(h);
      // A tap logs the left. The right comes before the drop, so the left rests.
      expect(nth(h.transport.lastState.upcoming, 0).restSeconds).toBe(90);

      await send(h.watch.done(fx.workoutId, first, T(10), "left"));
      expect(h.transport.lastState).toMatchObject({
        restEndsAt: null,
        otherRestEndsAt: T(11, 30),
      });
      expect(nth(h.transport.lastState.upcoming, 0).restSeconds).toBeNull();

      await send(h.watch.done(fx.workoutId, first, T(11), "right"));
      expect(h.transport.lastState.restEndsAt).toBeNull();
      expect(h.transport.lastState).not.toHaveProperty("otherRestEndsAt");

      await send(h.watch.done(fx.workoutId, drop, T(12)));
      expect(h.transport.lastState.restEndsAt).toBe(T(13, 30));
      expect(h.transport.lastState).not.toHaveProperty("otherRestEndsAt");
    });

    it("ends both rests before a drop, also when an earlier set is still open", async () => {
      const h = await harness();
      const { fx, rows, send } = await split(h);
      const [second, drop] = [nth(rows, 1), nth(rows, 2)];
      await h.store.transaction((tx) =>
        h.writer.patchSet(tx, drop, { ...EVEN_SET, type: "drop" }),
      );
      await send(h.watch.done(fx.workoutId, second, T(10), "left"));
      await send(h.watch.done(fx.workoutId, second, T(11), "right"));
      expect(nth(h.transport.lastState.upcoming, 0).setNumber).toBe(3);
      expect(h.transport.lastState.restEndsAt).toBeNull();
      expect(h.transport.lastState).not.toHaveProperty("otherRestEndsAt");
    });

    it("goes through every drop of a split set, also when an earlier set is still open", async () => {
      const h = await harness();
      const { fx, rows, send, upcoming } = await split(h);
      const [second, drop] = [nth(rows, 1), nth(rows, 2)];
      const lastDrop = "0193c8a1-0000-7000-8000-00000000d0d0";
      await h.store.transaction(async (tx) => {
        await h.writer.patchSet(tx, drop, { ...EVEN_SET, type: "drop" });
        await h.writer.createSet(tx, lastDrop, {
          workoutId: fx.workoutId,
          entryId: must(await tx.getSet(drop)).entryId,
          position: 3,
          type: "drop",
          weightG: 40_000,
          reps: 8,
        });
      });
      await send(h.watch.done(fx.workoutId, second, T(10), "left"));
      await send(h.watch.done(fx.workoutId, second, T(11), "right"));
      expect(upcoming()[0]).toEqual([3, undefined]);
      await send(h.watch.done(fx.workoutId, drop, T(12)));
      expect(upcoming()[0]).toEqual([4, undefined]);
      await send(h.watch.done(fx.workoutId, lastDrop, T(13)));
      expect(upcoming()).toEqual([[1, "left"]]);
    });

    it("goes back to a split set whose drop was logged first", async () => {
      const h = await harness();
      const { fx, rows, send, upcoming } = await split(h);
      const drop = nth(rows, 2);
      await h.store.transaction((tx) =>
        h.writer.patchSet(tx, drop, { ...EVEN_SET, type: "drop" }),
      );
      await send(h.watch.done(fx.workoutId, drop, T(10)));
      expect(upcoming()).toEqual([
        [2, "left"],
        [1, "left"],
      ]);
    });

    it("ends the rests before a drop for good, also once an earlier set gets a side", async () => {
      const h = await harness();
      const { fx, rows, send } = await split(h);
      const [first, second, drop] = [nth(rows, 0), nth(rows, 1), nth(rows, 2)];
      await h.store.transaction((tx) =>
        h.writer.patchSet(tx, drop, { ...EVEN_SET, type: "drop" }),
      );
      await send(h.watch.done(fx.workoutId, second, T(10), "left"));
      await send(h.watch.done(fx.workoutId, second, T(11), "right"));
      await send(h.watch.done(fx.workoutId, first, T(12), "right"));
      expect(h.transport.lastState).toMatchObject({
        restEndsAt: null,
        otherRestEndsAt: T(13, 30),
      });
    });

    it("offers the other side before a warm-up you skipped", async () => {
      const h = await harness();
      const { fx, rows, send, upcoming } = await split(h);
      const [warmup, first] = [nth(rows, 0), nth(rows, 1)];
      await h.store.transaction((tx) =>
        h.writer.patchSet(tx, warmup, { ...EVEN_SET, type: "warmup" }),
      );
      await send(h.watch.done(fx.workoutId, first, T(10), "left"));
      expect(upcoming()).toEqual([
        [2, "right"],
        [1, undefined],
        [3, "left"],
      ]);
      expect(h.transport.lastState).toMatchObject({
        restEndsAt: null,
        otherRestEndsAt: T(11, 30),
      });
      await send(h.watch.done(fx.workoutId, first, T(11), "right"));
      expect(upcoming()).toEqual([
        [1, undefined],
        [3, "left"],
      ]);
    });

    it("offers the side that follows, also when an earlier set has the other one open", async () => {
      const h = await harness();
      const { fx, rows, send, upcoming } = await split(h);
      await send(h.watch.done(fx.workoutId, nth(rows, 0), T(10), "right"));
      await send(h.watch.done(fx.workoutId, nth(rows, 1), T(11), "left"));
      expect(upcoming()[0]).toEqual([2, "right"]);
      expect(h.transport.lastState).toMatchObject({
        restEndsAt: T(11, 30),
        otherRestEndsAt: T(12, 30),
      });
    });

    it("offers a drop right after its set, also when an earlier set is still open", async () => {
      const h = await harness();
      const { fx, rows, send, upcoming } = await split(h);
      const [second, drop] = [nth(rows, 1), nth(rows, 2)];
      await h.store.transaction((tx) =>
        h.writer.patchSet(tx, drop, { type: "drop" }),
      );
      await send(h.watch.done(fx.workoutId, second, T(10), "left"));
      await send(h.watch.done(fx.workoutId, second, T(11), "right"));
      expect(upcoming()[0]?.[0]).toBe(3);
      expect(h.transport.lastState.restEndsAt).toBeNull();
    });

    it("stays on the exercise after a split set when an even one follows", async () => {
      const h = await harness();
      const { fx, rows, send, upcoming } = await split(h);
      await h.store.transaction((tx) =>
        h.writer.patchSet(tx, nth(rows, 1), EVEN_SET),
      );
      // Other exercises with open sets come before this one.
      await h.store.transaction((tx) =>
        h.writer.patchEntry(tx, nth(fx.entryIds, 1), { position: 99 }),
      );
      h.relay.notifyChanged();
      await settle(h);
      expect(h.transport.lastState.upcoming[0]?.entryId).not.toBe(
        fx.entryIds[1],
      );
      await send(h.watch.done(fx.workoutId, nth(rows, 0), T(10), "left"));
      await send(h.watch.done(fx.workoutId, nth(rows, 0), T(11), "right"));
      expect(upcoming()[0]).toEqual([2, undefined]);
      expect(h.transport.lastState.upcoming[0]?.setId).toBe(nth(rows, 1));
    });

    it("keeps the rest of a side when the other one does a late warm-up", async () => {
      const h = await harness();
      const { fx, rows, send } = await split(h);
      const [warmup, first] = [nth(rows, 0), nth(rows, 1)];
      await h.store.transaction((tx) =>
        h.writer.patchSet(tx, warmup, { type: "warmup" }),
      );
      await send(h.watch.done(fx.workoutId, first, T(10), "right"));
      await send(h.watch.done(fx.workoutId, warmup, T(11), "left"));
      expect(h.transport.lastState.upcoming[0]?.side).toBe("right");
      expect(h.transport.lastState.restEndsAt).toBe(T(11, 30));
      expect(h.transport.lastState).not.toHaveProperty("otherRestEndsAt");
    });

    it("has no rest for a side when the exercise's rest is off", async () => {
      const h = await harness();
      const { fx, rows, send } = await split(h);
      await h.store.transaction((tx) =>
        h.writer.patchEntry(tx, nth(fx.entryIds, 1), { restSeconds: 0 }),
      );
      await send(h.watch.done(fx.workoutId, nth(rows, 0), T(10), "left"));
      expect(nth(h.transport.lastState.upcoming, 0).restSeconds).toBeNull();
      expect(h.transport.lastState.restEndsAt).toBeNull();
      expect(h.transport.lastState).not.toHaveProperty("otherRestEndsAt");
    });

    it("refuses a command without a side, and one for a side that's gone", async () => {
      const h = await harness();
      const { fx, rows, send } = await split(h);
      const first = nth(rows, 0);
      expect(
        await send(h.watch.done(fx.workoutId, first, T(10))),
      ).toMatchObject({ ok: false, reason: "side_missing" });
      await h.store.transaction((tx) =>
        h.writer.patchSet(tx, first, {
          ...EVEN_SET,
          side: "leftOnly",
        }),
      );
      expect(
        await send(h.watch.done(fx.workoutId, first, T(10), "right")),
      ).toMatchObject({ ok: false, reason: "side_removed" });
      expect(setRow(h, first)?.completedAt).toBeNull();
    });

    it("a late command for one side doesn't hide behind a newer one for the other", async () => {
      const h = await harness();
      const { fx, rows, send } = await split(h);
      const first = nth(rows, 0);
      const left = h.watch.done(fx.workoutId, first, T(10), "left");
      const lateLeft = h.watch.done(fx.workoutId, first, T(12), "left");
      const right = h.watch.done(fx.workoutId, first, T(11), "right");
      const undoLeft = h.watch.undone(fx.workoutId, first, "left");
      await send(right);
      await send(left);
      expect(setRow(h, first)).toMatchObject({
        side: "right",
        completedAt: T(11),
        otherCompletedAt: T(10),
      });
      await send(undoLeft);
      await send(lateLeft);
      expect(setRow(h, first)).toMatchObject({
        side: "right",
        completedAt: T(11),
        otherCompletedAt: null,
      });
    });

    it("answers invalid for a side that isn't left or right", () => {
      const command = createHarness().watch.done(id(1, 0), id(1, 1), T(10));
      expect(
        parseWatchCommand({
          path: `/lite/v1/cmd/${command.msgId}`,
          data: JSON.stringify({ ...command, side: "both" }),
        }),
      ).toMatchObject({ kind: "invalid", why: "side" });
    });
  });

  describe("finishing a workout on the phone", () => {
    it("handles commands already in the phone's Data Layer before deleting incomplete sets", async () => {
      const h = await harness();
      const fx = await started(h);
      const s = S(fx, 0, 0);
      // The tap reached the phone's Data Layer, but no event has fired yet.
      const cmd = h.watch.done(fx.workoutId, s, T(30));
      h.transport.put(cmd);
      expect(await h.relay.finishWorkout(fx.workoutId, T(31))).toBe(true);
      expect(await h.relay.finishWorkout(fx.workoutId, T(32))).toBe(false);

      expect(setRow(h, s)?.completedAt).toBe(T(30));
      expect(h.store.listSets(fx.workoutId).map((r) => r.id)).toEqual([s]);
      expect(h.store.getWorkout(fx.workoutId)?.finishedAt).toBe(T(31));
      const state = h.transport.lastState;
      expect(state.workoutId).toBeNull();
      expect(state.handled).toEqual([{ msgId: cmd.msgId, ok: true }]);
      expect(h.transport.items.size).toBe(0);
    });

    it("a tap still in transit arrives after the finish and gets workout_finished", async () => {
      const h = await harness();
      const fx = await started(h);
      const inTransit = h.watch.done(fx.workoutId, S(fx, 1, 0), T(30));
      h.transport.connected = false;
      expect(await h.relay.watchConnected()).toBe(false);
      await h.relay.finishWorkout(fx.workoutId, T(31));
      h.transport.deliver(h.transport.put(inTransit));
      await h.relay.idle();
      expect(h.transport.lastState.handled).toEqual([
        { msgId: inTransit.msgId, ok: false, reason: "workout_finished" },
      ]);
      expect(h.store.listSets(fx.workoutId)).toHaveLength(0);
    });

    it("an undone for a completed set after the finish gets workout_finished and changes nothing", async () => {
      const h = await harness();
      const fx = await started(h);
      const s = S(fx, 0, 0);
      await h.store.transaction((tx) => h.actions.completeSet(tx, s, T(5)));
      await h.relay.finishWorkout(fx.workoutId, T(31));
      h.transport.deliver(h.transport.put(h.watch.undone(fx.workoutId, s)));
      await h.relay.idle();
      expect(setRow(h, s)?.completedAt).toBe(T(5));
      expect(h.transport.lastState.handled.at(-1)).toMatchObject({
        ok: false,
        reason: "workout_finished",
      });
    });

    it("a command that reaches the Data Layer as the finish starts still counts", async () => {
      const h = await harness();
      const fx = await started(h);
      const finishing = h.relay.finishWorkout(fx.workoutId, T(31));
      const cmd = h.watch.done(fx.workoutId, S(fx, 0, 0), T(30));
      const delivered = h.relay.handleCommands([h.transport.put(cmd)]);
      await Promise.all([finishing, delivered]);
      await h.relay.idle();
      expect(h.transport.lastState.handled).toEqual([
        { msgId: cmd.msgId, ok: true },
      ]);
      expect(h.store.listSets(fx.workoutId).map((r) => r.id)).toEqual([
        S(fx, 0, 0),
      ]);
    });

    it("a command queued behind a running finish gets workout_finished", async () => {
      const h = await harness();
      const fx = await started(h);
      // Hold the finish's state write so the command is queued while the finish runs.
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      let writing: () => void = () => {};
      const writeStarted = new Promise<void>((r) => {
        writing = r;
      });
      const realPut = h.transport.putState.bind(h.transport);
      h.transport.putState = async (json) => {
        writing();
        await gate;
        return realPut(json);
      };
      const finishing = h.relay.finishWorkout(fx.workoutId, T(31));
      await writeStarted;
      expect(h.store.getWorkout(fx.workoutId)?.finishedAt).toBe(T(31));
      const late = h.watch.done(fx.workoutId, S(fx, 0, 0), T(32));
      const delivered = h.relay.handleCommands([h.transport.put(late)]);
      release();
      await Promise.all([finishing, delivered]);
      expect(h.transport.lastState.handled.at(-1)).toEqual({
        msgId: late.msgId,
        ok: false,
        reason: "workout_finished",
      });
    });

    it("finishes even if listing the Data Layer fails", async () => {
      const h = await harness();
      const fx = await started(h);
      h.transport.listCommands = async () => {
        throw new Error("ApiException: 17");
      };
      await h.relay.finishWorkout(fx.workoutId, T(31));
      expect(h.store.getWorkout(fx.workoutId)?.finishedAt).toBe(T(31));
      expect(h.errors.map((e) => e.where)).toContain("listCommands");
    });
  });

  describe("council round 1 fixes", () => {
    it("a backlog over 100 commands never deletes an item before its msgId is published", async () => {
      const h = await harness();
      const fx = await started(h);
      h.transport.setConnected(false);
      await h.relay.idle();
      const ids: string[] = [];
      for (let i = 0; i < 105; i++) {
        const c = h.watch.undone(fx.workoutId, S(fx, 2, 1));
        h.transport.put(c);
        ids.push(c.msgId);
      }
      const logStart = h.transport.log.length;
      h.transport.setConnected(true);
      await h.relay.idle();
      // One pass handles the oldest 100. The rest wait a second, so the watch can receive the
      // first state before the next one overwrites it.
      expect(h.transport.items.size).toBe(5);
      await h.scheduler.advanceBy(999);
      expect(h.transport.items.size).toBe(5);
      await h.scheduler.advanceBy(1);
      await h.relay.idle();
      expect(h.transport.items.size).toBe(0);
      // Replay the Data Layer log: every delete follows a state whose handled list has that msgId.
      let lastHandled = new Set<string>();
      const seen = new Set<string>();
      for (const e of h.transport.log.slice(logStart)) {
        if (e.op === "put") {
          lastHandled = new Set(handledIds(e.state));
          for (const id of lastHandled) seen.add(id);
        } else {
          const msgId = e.path.slice("/lite/v1/cmd/".length);
          expect(lastHandled.has(msgId)).toBe(true);
        }
      }
      for (const id of ids) expect(seen.has(id)).toBe(true);
    });

    it("a newer unfinished workout replaces the cached one after notifyChanged", async () => {
      const h = await harness();
      const old = await seedWorkout(h.store, h.writer, {
        group: 2,
        startedAt: "2026-12-15T08:00:00.000Z",
        entries: [{ name: "a", sets: 1 }],
      });
      await h.relay.start();
      expect(h.transport.lastState.workoutId).toBe(old.workoutId);
      const fresh = await seedWorkout(h.store, h.writer, {
        group: 3,
        startedAt: "2026-12-15T10:00:00.000Z",
        entries: [{ name: "b", sets: 1 }],
      });
      h.relay.notifyChanged();
      await h.scheduler.advanceBy(16);
      await h.relay.idle();
      expect(h.transport.lastState.workoutId).toBe(fresh.workoutId);
    });

    it("a rejected newer command does not make an older one look applied", async () => {
      const h = await harness();
      const fx = await started(h);
      const s = S(fx, 0, 0);
      const done = h.watch.done(fx.workoutId, s, T(5));
      const undone = h.watch.undone(fx.workoutId, s);
      await h.relay.finishWorkout(fx.workoutId, T(6));
      h.transport.deliver(h.transport.put(undone));
      await h.relay.idle();
      h.transport.deliver(h.transport.put(done));
      await h.relay.idle();
      expect(h.transport.lastState.handled).toEqual([
        { msgId: undone.msgId, ok: false, reason: "workout_finished" },
        { msgId: done.msgId, ok: false, reason: "workout_finished" },
      ]);
    });

    it("a command for a friend's finished workout gets set_removed", async () => {
      const h = await harness();
      await started(h);
      await h.store.transaction((tx) =>
        tx.upsertWorkout({
          id: id(9, 0),
          ownerId: RIA,
          updatedAt: null,
          title: "Ria",
          notes: null,
          startedAt: T(0),
          finishedAt: T(1),
          routineId: null,
          source: "app",
          private: false,
          syncError: false,
        }),
      );
      const c = h.watch.done(id(9, 0), id(9, 1), T(5));
      h.transport.deliver(h.transport.put(c));
      await h.relay.idle();
      expect(nth(h.transport.lastState.handled, -1)).toEqual({
        msgId: c.msgId,
        ok: false,
        reason: "set_removed",
      });
    });

    it("finishWorkout resolves when only the state write after the finish fails", async () => {
      const h = await harness();
      const fx = await started(h);
      h.transport.failPuts = 1;
      await h.relay.finishWorkout(fx.workoutId, T(31));
      expect(h.store.getWorkout(fx.workoutId)?.finishedAt).toBe(T(31));
      expect(h.errors.map((e) => e.where)).toEqual(["finish publish"]);
    });

    it("finishWorkout refuses to finish when a pending command fails to apply", async () => {
      const h = await harness();
      const fx = await started(h);
      const s = S(fx, 1, 0);
      const realComplete = h.actions.completeSet;
      let fail = true;
      h.actions.completeSet = async (tx, setId, at) => {
        if (fail) throw new Error("SQLITE_BUSY");
        return realComplete(tx, setId, at);
      };
      h.transport.put(h.watch.done(fx.workoutId, s, T(30)));
      await expect(h.relay.finishWorkout(fx.workoutId, T(31))).rejects.toThrow(
        WatchCommandsFailedError,
      );
      expect(h.store.getWorkout(fx.workoutId)?.finishedAt).toBeNull();
      expect(setRow(h, s)).toBeDefined();

      fail = false;
      await h.relay.finishWorkout(fx.workoutId, T(32));
      expect(setRow(h, s)?.completedAt).toBe(T(30));
      expect(h.store.getWorkout(fx.workoutId)?.finishedAt).toBe(T(32));
    });

    it("a tap delivered while the finish's drain runs still counts", async () => {
      const h = await harness();
      const fx = await started(h);
      const first = h.watch.done(fx.workoutId, S(fx, 0, 0), T(29));
      const second = h.watch.done(fx.workoutId, S(fx, 0, 1), T(30));
      h.transport.put(first);
      // The second tap lands while the first one's transaction runs.
      const realComplete = h.actions.completeSet;
      let injected = false;
      h.actions.completeSet = async (tx, setId, at) => {
        if (!injected) {
          injected = true;
          h.transport.deliver(h.transport.put(second));
        }
        return realComplete(tx, setId, at);
      };
      await h.relay.finishWorkout(fx.workoutId, T(31));
      await h.relay.idle();
      expect(setRow(h, S(fx, 0, 1))?.completedAt).toBe(T(30));
      expect(handledIds(h.transport.lastState)).toEqual([
        first.msgId,
        second.msgId,
      ]);
    });
  });

  describe("council round 2 fixes", () => {
    it("retries a failed command transaction on its own, with backoff", async () => {
      const h = await harness();
      const fx = await started(h);
      const s = S(fx, 0, 0);
      let failures = 2;
      const realComplete = h.actions.completeSet;
      h.actions.completeSet = async (tx, setId, at) => {
        if (failures > 0) {
          failures--;
          throw new Error("SQLITE_BUSY");
        }
        return realComplete(tx, setId, at);
      };
      h.transport.deliver(h.transport.put(h.watch.done(fx.workoutId, s, T(5))));
      await h.relay.idle();
      expect(setRow(h, s)?.completedAt).toBeNull();
      await h.scheduler.advanceBy(1_000); // first retry fails, next waits 2 s
      await h.relay.idle();
      expect(setRow(h, s)?.completedAt).toBeNull();
      await h.scheduler.advanceBy(2_000);
      await h.relay.idle();
      expect(setRow(h, s)?.completedAt).toBe(T(5));
      expect(h.transport.items.size).toBe(0);
    });

    it("a failed state write keeps the items and acks them on the retry", async () => {
      const h = await harness();
      const fx = await started(h);
      const cmd = h.watch.done(fx.workoutId, S(fx, 0, 0), T(5));
      h.transport.failPuts = 1;
      h.transport.deliver(h.transport.put(cmd));
      await h.relay.idle();
      expect(h.transport.items.size).toBe(1);
      await settle(h);
      expect(h.transport.items.size).toBe(0);
      expect(handledIds(h.transport.lastState)).toEqual([cmd.msgId]);
      expect(opsFor(h, S(fx, 0, 0))).toHaveLength(2);
    });

    it("a failed state write after a phone change is retried", async () => {
      const h = await harness();
      const fx = await started(h);
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 0), T(5)),
      );
      h.transport.failPuts = 1;
      h.relay.notifyChanged();
      await settle(h);
      expect(nth(h.transport.lastState.upcoming, 0).setId).toBe(S(fx, 0, 1));
    });

    it("a tap delivered during the finish transaction rolls it back and counts", async () => {
      const h = await harness();
      const fx = await started(h);
      const late = h.watch.done(fx.workoutId, S(fx, 1, 2), T(30));
      const realFinish = h.actions.finishWorkout;
      let calls = 0;
      h.actions.finishWorkout = async (tx, workoutId, at) => {
        calls++;
        await realFinish(tx, workoutId, at);
        if (calls === 1) h.transport.deliver(h.transport.put(late));
      };
      await h.relay.finishWorkout(fx.workoutId, T(31));
      await h.relay.idle();
      expect(calls).toBe(2);
      expect(setRow(h, S(fx, 1, 2))?.completedAt).toBe(T(30));
      expect(h.store.getWorkout(fx.workoutId)?.finishedAt).toBe(T(31));
      expect(h.store.listSets(fx.workoutId).map((r) => r.id)).toEqual([
        S(fx, 1, 2),
      ]);
      expect(h.transport.lastState.handled).toEqual([
        { msgId: late.msgId, ok: true },
      ]);
    });

    it("answers invalid for timestamps the server would reject", async () => {
      const h = await harness();
      const fx = await started(h);
      const bad = [
        "2026-02-30T09:00:00.000Z",
        "2026-12-15T24:00:00.000Z",
        "2026-12-15T09:00:00.000+01:00",
        "+275760-09-13T00:00:00.000Z",
        "-000001-01-01T00:00:00.000Z",
        "2026-12-15 09:00:00.000Z",
      ];
      const cmds = bad.map((completedAt) => ({
        ...h.watch.done(fx.workoutId, S(fx, 0, 0), T(5)),
        completedAt,
      }));
      h.transport.deliver(...cmds.map((c) => h.transport.put(c)));
      await h.relay.idle();
      expect(h.transport.lastState.handled.map((r) => r.ok)).toEqual(
        bad.map(() => false),
      );
      expect(setRow(h, S(fx, 0, 0))?.completedAt).toBeNull();
    });

    it("publishNow looks the active workout up again", async () => {
      const h = await harness();
      await seedWorkout(h.store, h.writer, {
        group: 2,
        startedAt: "2026-12-15T08:00:00.000Z",
        entries: [{ name: "a", sets: 1 }],
      });
      await h.relay.start();
      const fresh = await seedWorkout(h.store, h.writer, {
        group: 3,
        startedAt: "2026-12-15T10:00:00.000Z",
        entries: [{ name: "b", sets: 1 }],
      });
      await h.relay.publishNow();
      expect(h.transport.lastState.workoutId).toBe(fresh.workoutId);
    });

    it("an onEvent handler that throws does not stop a batch", async () => {
      const h = await harness({
        onEvent: () => {
          throw new Error("app bug");
        },
      });
      const fx = await started(h);
      const a = h.watch.done(fx.workoutId, S(fx, 0, 0), T(5));
      const b = h.watch.done(fx.workoutId, S(fx, 0, 1), T(6));
      h.transport.deliver(h.transport.put(a), h.transport.put(b));
      await h.relay.idle();
      expect(handledIds(h.transport.lastState)).toEqual([a.msgId, b.msgId]);
      expect(h.transport.items.size).toBe(0);
    });
  });

  describe("council round 3 fixes", () => {
    it("accepts Instant.toString() forms and stores them in milliseconds", async () => {
      const h = await harness();
      const fx = await started(h);
      const forms: Array<[string, string]> = [
        ["2026-12-15T09:12:30Z", "2026-12-15T09:12:30.000Z"],
        ["2026-12-15T09:12:30.5Z", "2026-12-15T09:12:30.500Z"],
        ["2026-12-15T09:12:30.123456789Z", "2026-12-15T09:12:30.123Z"],
      ];
      for (const [i, [sent]] of forms.entries()) {
        const c = {
          ...h.watch.done(fx.workoutId, S(fx, 1, i), T(5)),
          completedAt: sent,
        };
        h.transport.deliver(h.transport.put(c));
      }
      await h.relay.idle();
      for (const [i, [, stored]] of forms.entries()) {
        expect(setRow(h, S(fx, 1, i))?.completedAt).toBe(stored);
      }
    });

    it("finishes without spinning while state writes keep failing", async () => {
      const h = await harness();
      const fx = await started(h);
      const cmd = h.watch.done(fx.workoutId, S(fx, 0, 0), T(30));
      h.transport.put(cmd);
      const putsBefore = h.transport.states.length;
      let attempts = 0;
      const realPut = h.transport.putState.bind(h.transport);
      h.transport.putState = async (json) => {
        attempts++;
        if (attempts <= 50) throw new Error("putDataItem failed");
        return realPut(json);
      };
      await h.relay.finishWorkout(fx.workoutId, T(31));
      expect(attempts).toBeLessThanOrEqual(3);
      expect(h.store.getWorkout(fx.workoutId)?.finishedAt).toBe(T(31));
      expect(setRow(h, S(fx, 0, 0))?.completedAt).toBe(T(30));
      expect(h.transport.items.size).toBe(1); // not deleted before its result went out
      attempts = 50;
      await settle(h);
      expect(h.transport.states.length).toBeGreaterThan(putsBefore);
      expect(h.transport.lastState.workoutId).toBeNull();
      expect(handledIds(h.transport.lastState)).toContain(cmd.msgId);
      expect(h.transport.items.size).toBe(0);
    });

    it("a delivery right after a full pass waits for the pass interval", async () => {
      const h = await harness();
      const fx = await started(h);
      const items = Array.from({ length: 149 }, () =>
        h.transport.put(h.watch.undone(fx.workoutId, S(fx, 2, 1))),
      );
      const logStart = h.transport.log.length;
      h.transport.deliver(...items);
      await h.relay.idle();
      expect(h.transport.items.size).toBe(49);
      await h.scheduler.advanceBy(10);
      h.transport.deliver(
        h.transport.put(h.watch.undone(fx.workoutId, S(fx, 2, 1))),
      );
      await h.relay.idle();
      expect(h.transport.items.size).toBe(50);
      await settle(h);
      expect(h.transport.items.size).toBe(0);
      // No state write may push out results whose items were deleted less than a second ago.
      let lastHandled = new Set<string>();
      for (const e of h.transport.log.slice(logStart)) {
        if (e.op === "put") lastHandled = new Set(handledIds(e.state));
        else
          expect(lastHandled.has(e.path.slice("/lite/v1/cmd/".length))).toBe(
            true,
          );
      }
    });

    it("finish with force: true skips a command that keeps failing", async () => {
      const h = await harness();
      const fx = await started(h);
      const s = S(fx, 1, 0);
      h.actions.completeSet = async () => {
        throw new Error("constraint failed");
      };
      h.transport.put(h.watch.done(fx.workoutId, s, T(30)));
      await expect(h.relay.finishWorkout(fx.workoutId, T(31))).rejects.toThrow(
        WatchCommandsFailedError,
      );
      await h.relay.finishWorkout(fx.workoutId, T(31), { force: true });
      expect(h.store.getWorkout(fx.workoutId)?.finishedAt).toBe(T(31));
      expect(setRow(h, s)).toBeUndefined();
    });

    it("five taps during five finish attempts are all applied", async () => {
      const h = await harness();
      const fx = await started(h);
      const taps = [0, 1, 2, 3, 4].map((i) =>
        h.watch.done(fx.workoutId, S(fx, 1, i % 3), T(30 + i)),
      );
      const realFinish = h.actions.finishWorkout;
      let calls = 0;
      h.actions.finishWorkout = async (tx, workoutId, at) => {
        const tap = taps[calls++];
        await realFinish(tx, workoutId, at);
        if (tap) h.transport.deliver(h.transport.put(tap));
      };
      await h.relay.finishWorkout(fx.workoutId, T(40));
      await settle(h);
      expect(calls).toBe(6);
      expect(
        h.transport.lastState.handled.filter((r) => r.ok).map((r) => r.msgId),
      ).toEqual(taps.map((t) => t.msgId));
    });

    it("a failed delete keeps the item and retries it, without applying it again", async () => {
      const h = await harness();
      const fx = await started(h);
      const cmd = h.watch.done(fx.workoutId, S(fx, 0, 0), T(5));
      h.transport.failDeletes = 1;
      h.transport.deliver(h.transport.put(cmd));
      await h.relay.idle();
      expect(h.transport.items.size).toBe(1);
      // A relist before the retry does not apply it again.
      await h.relay.resync();
      await settle(h);
      expect(h.transport.items.size).toBe(0);
      expect(opsFor(h, S(fx, 0, 0))).toHaveLength(2);
      expect(h.events.filter((e) => e.type === "command_handled")).toHaveLength(
        1,
      );
    });

    it("publishNow rejects when the write fails and retries on its own", async () => {
      const h = await harness();
      const fx = await started(h);
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 0), T(5)),
      );
      h.transport.failPuts = 1;
      await expect(h.relay.publishNow()).rejects.toThrow("putDataItem failed");
      await settle(h);
      expect(nth(h.transport.lastState.upcoming, 0).setId).toBe(S(fx, 0, 1));
    });

    it("picks the newest workout by time, not by string, when precisions differ", async () => {
      const h = await harness();
      const late = await seedWorkout(h.store, h.writer, {
        group: 2,
        startedAt: "2026-12-15T09:00:00.500Z",
        entries: [{ name: "a", sets: 1 }],
      });
      await h.store.transaction(async (tx) => {
        const w = await tx.getWorkout(late.workoutId);
        if (!w) throw new Error("missing");
        await tx.upsertWorkout({
          ...w,
          id: id(3, 0),
          startedAt: "2026-12-15T09:00:00Z",
        });
      });
      await h.relay.start();
      expect(h.transport.lastState.workoutId).toBe(late.workoutId);
    });
  });

  describe("council round 4 fixes", () => {
    it("results still go out when the finish transaction itself fails", async () => {
      const h = await harness();
      const fx = await started(h);
      const cmd = h.watch.done(fx.workoutId, S(fx, 0, 0), T(30));
      h.transport.put(cmd);
      h.actions.finishWorkout = async () => {
        throw new Error("SQLITE_FULL");
      };
      await expect(h.relay.finishWorkout(fx.workoutId, T(31))).rejects.toThrow(
        "SQLITE_FULL",
      );
      await settle(h);
      expect(handledIds(h.transport.lastState)).toEqual([cmd.msgId]);
      expect(h.transport.items.size).toBe(0);
      expect(h.store.getWorkout(fx.workoutId)?.finishedAt).toBeNull();
    });

    it("force: true skips only the failing command, not one that arrived meanwhile", async () => {
      const h = await harness();
      const fx = await started(h);
      const badSet = S(fx, 1, 0);
      const good = h.watch.done(fx.workoutId, S(fx, 2, 0), T(31));
      const realComplete = h.actions.completeSet;
      let delivered = false;
      h.actions.completeSet = async (tx, setId, at) => {
        if (setId === badSet) {
          if (!delivered) {
            delivered = true;
            h.transport.deliver(h.transport.put(good));
          }
          throw new Error("constraint failed");
        }
        return realComplete(tx, setId, at);
      };
      h.transport.put(h.watch.done(fx.workoutId, badSet, T(30)));
      await h.relay.finishWorkout(fx.workoutId, T(32), { force: true });
      expect(setRow(h, S(fx, 2, 0))?.completedAt).toBe(T(31));
      expect(setRow(h, badSet)).toBeUndefined();
    });

    it("a clock moved back waits one interval on the new clock, not the jump", async () => {
      const h = await harness();
      const fx = await started(h);
      const items = Array.from({ length: 120 }, () =>
        h.transport.put(h.watch.undone(fx.workoutId, S(fx, 2, 1))),
      );
      const logStart = h.transport.log.length;
      h.transport.deliver(...items);
      await h.relay.idle();
      expect(h.transport.items.size).toBe(20);
      h.scheduler.nowMs -= 3_600_000; // the user sets the clock back an hour
      // A new tap starts a pass at once. It must not replace the last batch's results yet.
      h.transport.deliver(
        h.transport.put(h.watch.undone(fx.workoutId, S(fx, 2, 1))),
      );
      await h.relay.idle();
      expect(h.transport.items.size).toBe(21);
      await h.scheduler.advanceBy(1_000);
      await h.relay.idle();
      expect(h.transport.items.size).toBe(0);
      let lastHandled = new Set<string>();
      for (const e of h.transport.log.slice(logStart)) {
        if (e.op === "put") lastHandled = new Set(handledIds(e.state));
        else
          expect(lastHandled.has(e.path.slice("/lite/v1/cmd/".length))).toBe(
            true,
          );
      }
      h.relay.stop();
    });

    it("an unparsable startedAt never beats a real one", async () => {
      const h = await harness();
      const broken = await seedWorkout(h.store, h.writer, {
        group: 2,
        entries: [{ name: "a", sets: 1 }],
      });
      await h.store.transaction(async (tx) => {
        const w = await tx.getWorkout(broken.workoutId);
        if (!w) throw new Error("missing");
        await tx.upsertWorkout({ ...w, startedAt: "yesterday" });
      });
      const real = await seedWorkout(h.store, h.writer, {
        group: 3,
        entries: [{ name: "b", sets: 1 }],
      });
      await h.relay.start();
      expect(h.transport.lastState.workoutId).toBe(real.workoutId);
    });

    it("state write retries back off", async () => {
      const h = await harness();
      const fx = await started(h);
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 0), T(5)),
      );
      let attempts = 0;
      h.transport.putState = async () => {
        attempts++;
        throw new Error("putDataItem failed");
      };
      h.relay.notifyChanged();
      await h.scheduler.advanceBy(60_000);
      await h.relay.idle();
      // 16 ms, then 1, 2, 4, 8, 16, 30 s: 7 attempts in a minute, not 60.
      expect(attempts).toBeLessThanOrEqual(8);
      expect(attempts).toBeGreaterThanOrEqual(5);
      h.relay.stop();
    });
  });

  describe("council round 5 fixes", () => {
    it("a finish over 500 commands keeps inbox rows until their items are deleted", async () => {
      const h = await harness();
      const fx = await started(h);
      const cmds = Array.from({ length: 520 }, () =>
        h.watch.undone(fx.workoutId, S(fx, 2, 1)),
      );
      for (const c of cmds) h.transport.put(c);
      h.transport.failPuts = 1_000; // the app dies before any result goes out
      await h.relay.finishWorkout(fx.workoutId, T(31));
      h.relay.stop();
      const opsAfterFinish = h.store.getOutbox().length;
      const inbox = new Set(h.store.getWatchInbox().map((e) => e.msgId));
      for (const c of cmds) expect(inbox.has(c.msgId)).toBe(true);
      // Restart: every item is still there, and none is applied again.
      h.transport.failPuts = 0;
      h.restart();
      await h.relay.start();
      await settle(h);
      expect(h.store.getOutbox()).toHaveLength(opsAfterFinish);
      expect(h.transport.items.size).toBe(0);
    });

    it("a reconnect write that fails once is still written on the retry", async () => {
      const h = await harness();
      await started(h);
      const before = h.transport.states.length;
      h.transport.failPuts = 1;
      h.transport.setConnected(true);
      await h.relay.idle();
      expect(h.transport.states.length).toBe(before);
      await settle(h);
      expect(h.transport.states.length).toBe(before + 1);
    });

    it("a phone edit during a long retry backoff goes out within a frame", async () => {
      const h = await harness();
      const fx = await started(h);
      h.transport.failPuts = 5;
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 0), T(5)),
      );
      h.relay.notifyChanged();
      // 16 ms, then retries at 1, 2, 4, 8 s: the next one is 16 s away.
      await h.scheduler.advanceBy(15_100);
      await h.relay.idle();
      expect(h.transport.failPuts).toBe(0);
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 1), T(6)),
      );
      h.relay.notifyChanged();
      await h.scheduler.advanceBy(16);
      await h.relay.idle();
      expect(nth(h.transport.lastState.upcoming, 0).setId).toBe(S(fx, 0, 2));
      h.relay.stop();
    });

    it("an unparsable completedAt never wins restEndsAt or lastPr", async () => {
      const h = await harness();
      const fx = await pushDay(h);
      await h.store.transaction(async (tx) => {
        await h.actions.completeSet(tx, S(fx, 0, 0), T(4));
        const row = await tx.getSet(S(fx, 0, 0));
        if (!row) throw new Error("missing");
        await tx.upsertSet({ ...row, completedAt: "garbage" });
        await h.actions.completeSet(tx, S(fx, 0, 1), T(8));
      });
      await h.relay.start();
      expect(h.transport.lastState.restEndsAt).toBe(T(10));
      expect(h.transport.lastState.lastPr?.setId).toBe(S(fx, 0, 1));
    });

    it("ignores deletion events forwarded as items with no data", async () => {
      const h = await harness();
      const fx = await started(h);
      const cmd = h.watch.done(fx.workoutId, S(fx, 0, 0), T(5));
      h.transport.deliver(h.transport.put(cmd));
      await h.relay.idle();
      h.transport.deliver({ path: `/lite/v1/cmd/${cmd.msgId}`, data: "" });
      await h.relay.idle();
      expect(h.events.filter((e) => e.type === "command_handled")).toHaveLength(
        1,
      );
    });
  });

  describe("council round 6 fixes", () => {
    it("holds results while the watch is disconnected and sends them on reconnect", async () => {
      const h = await harness();
      const fx = await started(h);
      h.transport.setConnected(false);
      await h.relay.idle();
      const puts = h.transport.states.length;
      const cmd = h.watch.done(fx.workoutId, S(fx, 0, 0), T(5));
      h.transport.deliver(h.transport.put(cmd));
      await h.relay.idle();
      expect(setRow(h, S(fx, 0, 0))?.completedAt).toBe(T(5)); // applied at once
      expect(h.transport.items.size).toBe(1); // but not deleted
      expect(handledIds(h.transport.lastState)).not.toContain(cmd.msgId);
      expect(h.scheduler.timers.size).toBe(0); // no polling while disconnected
      h.transport.setConnected(true);
      await settle(h);
      expect(h.transport.states.length).toBeGreaterThan(puts);
      expect(handledIds(h.transport.lastState)).toContain(cmd.msgId);
      expect(h.transport.items.size).toBe(0);
    });

    it("finishing twice changes nothing", async () => {
      const h = await harness();
      const fx = await started(h);
      await h.relay.finishWorkout(fx.workoutId, T(31));
      const ops = h.store.getOutbox().length;
      await h.relay.finishWorkout(fx.workoutId, T(45));
      expect(h.store.getWorkout(fx.workoutId)?.finishedAt).toBe(T(31));
      expect(h.store.getOutbox()).toHaveLength(ops);
    });

    it("after a crash, relisting over 500 items never prunes their inbox rows", async () => {
      const h = await harness();
      const fx = await started(h);
      const older = h.watch.undone(fx.workoutId, S(fx, 2, 0)); // smallest msgId
      const cmds = Array.from({ length: 520 }, () =>
        h.watch.undone(fx.workoutId, S(fx, 2, 1)),
      );
      for (const c of cmds) h.transport.put(c);
      h.transport.failPuts = 1_000;
      await h.relay.finishWorkout(fx.workoutId, T(31));
      h.relay.stop();
      const ops = h.store.getOutbox().length;
      // Restart with an older command that arrived late.
      h.transport.failPuts = 0;
      h.transport.put(older);
      const eventsBefore = h.events.length;
      h.restart();
      await h.relay.start();
      await settle(h);
      expect(h.store.getOutbox()).toHaveLength(ops);
      expect(h.transport.items.size).toBe(0);
      expect(
        h.events
          .slice(eventsBefore)
          .filter((e) => e.type === "command_handled" && !e.duplicate),
      ).toHaveLength(1); // only `older`, answered workout_finished
    });

    it("deletes that keep failing don't stall new taps", async () => {
      const h = await harness();
      const fx = await started(h);
      const stuck = new Set<string>();
      const realDelete = h.transport.deleteCommand.bind(h.transport);
      h.transport.deleteCommand = async (path) => {
        if (stuck.has(path)) throw new Error("deleteDataItems failed");
        return realDelete(path);
      };
      const backlog = Array.from({ length: 150 }, () =>
        h.transport.put(h.watch.undone(fx.workoutId, S(fx, 2, 1))),
      );
      for (const item of backlog.slice(0, 100)) stuck.add(item.path);
      h.transport.deliver(...backlog);
      await h.relay.idle();
      await h.scheduler.advanceBy(1_000);
      await h.relay.idle();
      const tap = h.watch.done(fx.workoutId, S(fx, 0, 0), T(30));
      h.transport.deliver(h.transport.put(tap));
      await h.relay.idle();
      await h.scheduler.advanceBy(1_000);
      await h.relay.idle();
      expect(setRow(h, S(fx, 0, 0))?.completedAt).toBe(T(30));
      expect(handledIds(h.transport.lastState)).toContain(tap.msgId);
      expect(h.transport.items.size).toBe(100); // only the stuck ones
      h.relay.stop();
    });

    it("retries deleting an item with no usable ID", async () => {
      const h = await harness();
      await started(h);
      const item = { path: "/lite/v1/cmd/garbage", data: "{}" };
      h.transport.items.set(item.path, item.data);
      h.transport.failDeletes = 2; // the first try and the same pass's retry
      h.transport.deliver(item);
      await h.relay.idle();
      expect(h.transport.items.size).toBe(1);
      await settle(h);
      expect(h.transport.items.size).toBe(0);
    });
  });

  describe("council round 7 fixes", () => {
    const deletesFollowTheirState = (h: RelayHarness, from: number) => {
      let lastHandled = new Set<string>();
      for (const e of h.transport.log.slice(from)) {
        if (e.op === "put") lastHandled = new Set(handledIds(e.state));
        else
          expect(lastHandled.has(e.path.slice("/lite/v1/cmd/".length))).toBe(
            true,
          );
      }
    };

    it("a cold start with the watch away holds everything until it connects", async () => {
      const h = await harness();
      const fx = await pushDay(h);
      for (let i = 0; i < 150; i++) {
        h.transport.put(h.watch.undone(fx.workoutId, S(fx, 2, 1)));
      }
      h.transport.connected = false; // no change event will come
      const logStart = h.transport.log.length;
      await h.relay.start();
      await settle(h);
      expect(h.transport.items.size).toBe(150);
      expect(h.transport.lastState.handled).toEqual([]);
      h.transport.setConnected(true);
      await settle(h);
      expect(h.transport.items.size).toBe(0);
      deletesFollowTheirState(h, logStart);
    });

    it("a restart after a missed reconnect event reads the real state", async () => {
      const h = await harness();
      const fx = await started(h);
      h.transport.setConnected(false);
      await h.relay.idle();
      h.relay.stop();
      h.transport.connected = true; // reconnected while nobody listened
      await h.relay.start();
      const cmd = h.watch.done(fx.workoutId, S(fx, 0, 0), T(5));
      h.transport.deliver(h.transport.put(cmd));
      await h.relay.idle();
      expect(handledIds(h.transport.lastState)).toContain(cmd.msgId);
      expect(h.transport.items.size).toBe(0);
    });

    it("applies every command while disconnected, so the phone shows every tap", async () => {
      const h = await harness();
      const fx = await seedWorkout(h.store, h.writer, {
        entries: [{ name: "a", sets: 150 }],
      });
      await h.relay.start();
      h.transport.setConnected(false);
      await h.relay.idle();
      h.transport.deliver(
        ...nth(fx.setIds, 0).map((s) =>
          h.transport.put(h.watch.done(fx.workoutId, s, T(5))),
        ),
      );
      await h.relay.idle();
      expect(h.store.listSets(fx.workoutId).every((r) => r.completedAt)).toBe(
        true,
      );
      expect(h.transport.items.size).toBe(150);
      h.relay.stop();
    });

    it("after a dropout, the reconnect write repeats results the watch may have missed", async () => {
      const h = await harness();
      const fx = await started(h);
      const first = Array.from({ length: 100 }, () =>
        h.watch.undone(fx.workoutId, S(fx, 2, 1)),
      );
      h.transport.deliver(...first.map((c) => h.transport.put(c)));
      await h.relay.idle();
      const more = Array.from({ length: 50 }, () =>
        h.watch.undone(fx.workoutId, S(fx, 2, 1)),
      );
      h.transport.deliver(...more.map((c) => h.transport.put(c)));
      await h.relay.idle();
      await h.scheduler.advanceBy(10);
      h.transport.setConnected(false);
      await h.relay.idle();
      await h.scheduler.advanceBy(60_000);
      await h.relay.idle();
      const logStart = h.transport.log.length;
      h.transport.setConnected(true);
      await h.relay.idle();
      const afterReconnect = h.transport.log
        .slice(logStart)
        .find((e) => e.op === "put");
      if (afterReconnect?.op !== "put") throw new Error("no write");
      const ids = new Set(handledIds(afterReconnect.state));
      for (const c of first) expect(ids.has(c.msgId)).toBe(true);
      await settle(h);
      expect(h.transport.items.size).toBe(0);
      deletesFollowTheirState(h, logStart);
    });

    it("a stuck delete doesn't slow a backlog to the delete backoff", async () => {
      const h = await harness();
      const fx = await started(h);
      const stuck = h.transport.put(
        h.watch.done(fx.workoutId, S(fx, 0, 0), T(5)),
      );
      const realDelete = h.transport.deleteCommand.bind(h.transport);
      h.transport.deleteCommand = async (path) => {
        if (path === stuck.path) throw new Error("deleteDataItems failed");
        return realDelete(path);
      };
      h.transport.deliver(stuck);
      await h.relay.idle();
      for (let i = 0; i < 6; i++) {
        await h.scheduler.advanceBy(30_000);
        await h.relay.idle();
      }
      h.transport.deliver(
        ...Array.from({ length: 150 }, () =>
          h.transport.put(h.watch.undone(fx.workoutId, S(fx, 2, 1))),
        ),
      );
      await h.relay.idle();
      await h.scheduler.advanceBy(1_000);
      await h.relay.idle();
      expect(h.transport.items.size).toBe(1);
      h.relay.stop();
    });

    it("a phone edit while the watch is away doesn't leak held results", async () => {
      const h = await harness();
      const fx = await started(h);
      h.transport.setConnected(false);
      await h.relay.idle();
      const held = h.watch.done(fx.workoutId, S(fx, 0, 0), T(5));
      h.transport.deliver(h.transport.put(held));
      await h.relay.idle();
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 0, 1), T(6)),
      );
      h.relay.notifyChanged();
      await h.scheduler.advanceBy(16);
      await h.relay.idle();
      expect(handledIds(h.transport.lastState)).not.toContain(held.msgId);
      expect(h.transport.items.size).toBe(1);
      h.relay.stop();
    });

    it("results from a failed write don't go out with an unrelated write", async () => {
      const h = await harness();
      const fx = await started(h);
      const cmd = h.watch.done(fx.workoutId, S(fx, 0, 0), T(5));
      h.transport.failPuts = 1;
      h.transport.deliver(h.transport.put(cmd));
      await h.relay.idle();
      await h.store.transaction((tx) =>
        h.actions.completeSet(tx, S(fx, 1, 0), T(6)),
      );
      h.relay.notifyChanged();
      await h.scheduler.advanceBy(16);
      await h.relay.idle();
      expect(handledIds(h.transport.lastState)).not.toContain(cmd.msgId);
      await settle(h);
      expect(handledIds(h.transport.lastState)).toContain(cmd.msgId);
      expect(h.transport.items.size).toBe(0);
    });
  });

  describe("council round 8 fixes", () => {
    async function batchThenDrop(
      h: RelayHarness,
      fx: WorkoutFixture,
      dropAfterMs: number,
    ) {
      const first = Array.from({ length: 100 }, () =>
        h.watch.undone(fx.workoutId, S(fx, 2, 1)),
      );
      h.transport.deliver(...first.map((c) => h.transport.put(c)));
      await h.relay.idle();
      await h.scheduler.advanceBy(dropAfterMs);
      h.transport.setConnected(false);
      await h.relay.idle();
      const held = Array.from({ length: 150 }, () =>
        h.watch.undone(fx.workoutId, S(fx, 2, 1)),
      );
      h.transport.deliver(...held.map((c) => h.transport.put(c)));
      await h.relay.idle();
      await h.scheduler.advanceBy(60_000);
      return first.map((c) => c.msgId);
    }

    it("a drop late in the interval still gets a full second for the repeat", async () => {
      const h = await harness();
      const fx = await started(h);
      const first = await batchThenDrop(h, fx, 950);
      h.transport.setConnected(true);
      await h.relay.idle();
      await h.scheduler.advanceBy(60);
      h.transport.deliver(
        h.transport.put(h.watch.undone(fx.workoutId, S(fx, 2, 1))),
      );
      await h.relay.idle();
      await h.scheduler.advanceBy(900);
      await h.relay.idle();
      // Everything written in the second after the repeat still carries the pre-drop results.
      const ids = new Set(handledIds(h.transport.lastState));
      for (const id of first) expect(ids.has(id)).toBe(true);
      await settle(h);
      expect(h.transport.items.size).toBe(0);
    });

    it("stop and start across a drop repeat the pre-drop results first", async () => {
      const h = await harness();
      const fx = await started(h);
      const first = await batchThenDrop(h, fx, 500);
      h.relay.stop();
      h.transport.connected = true; // back while nobody listened
      const logStart = h.transport.log.length;
      await h.relay.start();
      const firstPut = h.transport.log
        .slice(logStart)
        .find((e) => e.op === "put");
      if (firstPut?.op !== "put") throw new Error("no write");
      const ids = new Set(handledIds(firstPut.state));
      for (const id of first) expect(ids.has(id)).toBe(true);
      expect(h.transport.items.size).toBe(150); // held ones wait a full second
      await settle(h);
      expect(h.transport.items.size).toBe(0);
    });

    it("a failed connection probe keeps the last known state", async () => {
      const h = await harness();
      const fx = await started(h);
      h.transport.setConnected(false);
      await h.relay.idle();
      h.relay.stop();
      h.transport.isWatchConnected = async () => {
        throw new Error("ApiException: 17");
      };
      h.transport.put(h.watch.done(fx.workoutId, S(fx, 0, 0), T(5)));
      await h.relay.start();
      await h.relay.idle();
      expect(setRow(h, S(fx, 0, 0))?.completedAt).toBe(T(5));
      expect(h.transport.items.size).toBe(1); // held, not deleted
      h.relay.stop();
    });

    it("a drop mid-backlog still applies what was queued", async () => {
      const h = await harness();
      const fx = await seedWorkout(h.store, h.writer, {
        entries: [{ name: "a", sets: 150 }],
      });
      await h.relay.start();
      h.transport.deliver(
        ...nth(fx.setIds, 0).map((s) =>
          h.transport.put(h.watch.done(fx.workoutId, s, T(5))),
        ),
      );
      await h.relay.idle();
      h.transport.setConnected(false);
      await h.relay.idle();
      expect(h.store.listSets(fx.workoutId).every((r) => r.completedAt)).toBe(
        true,
      );
      expect(h.scheduler.timers.size).toBe(0);
      h.relay.stop();
    });

    it("nothing wakes the relay while the watch is away", async () => {
      const h = await harness();
      await started(h);
      h.transport.setConnected(false);
      await h.relay.idle();
      const item = { path: "/lite/v1/cmd/garbage", data: "{}" };
      h.transport.items.set(item.path, item.data);
      h.transport.failDeletes = 5;
      h.transport.deliver(item);
      await h.relay.idle();
      expect(h.scheduler.timers.size).toBe(0);
      h.transport.failDeletes = 0;
      h.transport.setConnected(true);
      await settle(h);
      expect(h.transport.items.size).toBe(0);
    });
  });

  describe("council round 9 fixes", () => {
    async function sentThenPending(h: RelayHarness, fx: WorkoutFixture) {
      const first = Array.from({ length: 100 }, () =>
        h.watch.undone(fx.workoutId, S(fx, 2, 1)),
      );
      const rest = Array.from({ length: 100 }, () =>
        h.watch.undone(fx.workoutId, S(fx, 2, 1)),
      );
      h.transport.deliver(
        ...[...first, ...rest].map((c) => h.transport.put(c)),
      );
      await h.relay.idle();
      expect(h.transport.items.size).toBe(100);
      return first.map((c) => c.msgId);
    }

    const keepsAll = (h: RelayHarness, ids: string[]) => {
      const handled = new Set(handledIds(h.transport.lastState));
      for (const id of ids) expect(handled.has(id)).toBe(true);
    };

    it("a disconnect and reconnect in the same tick doesn't replace unseen results", async () => {
      const h = await harness();
      const fx = await started(h);
      const first = await sentThenPending(h, fx);
      h.transport.setConnected(false);
      h.transport.setConnected(true);
      await h.relay.idle();
      keepsAll(h, first);
      expect(h.transport.items.size).toBe(100);
      await h.scheduler.advanceBy(1_000);
      await h.relay.idle();
      expect(h.transport.items.size).toBe(0);
    });

    it("two flaps before the resync runs keep the repeat", async () => {
      const h = await harness();
      const fx = await started(h);
      const first = await sentThenPending(h, fx);
      h.transport.setConnected(false);
      h.transport.setConnected(true);
      h.transport.setConnected(false);
      h.transport.setConnected(true);
      await h.relay.idle();
      keepsAll(h, first);
      expect(h.transport.items.size).toBe(100);
      await settle(h);
      expect(h.transport.items.size).toBe(0);
    });

    it("a failed repeat write is retried before anything new goes out", async () => {
      const h = await harness();
      const fx = await started(h);
      const first = await sentThenPending(h, fx);
      h.transport.setConnected(false);
      await h.relay.idle();
      await h.scheduler.advanceBy(10_000);
      h.transport.failPuts = 1;
      h.transport.setConnected(true);
      await h.relay.idle();
      expect(h.transport.items.size).toBe(100);
      await h.scheduler.advanceBy(1_000); // the retry writes the repeat
      await h.relay.idle();
      keepsAll(h, first);
      expect(h.transport.items.size).toBe(100);
      await settle(h);
      expect(h.transport.items.size).toBe(0);
    });
  });

  describe("council round 10 fixes", () => {
    it("a drop during the repeat write keeps the repeat and touches nothing else", async () => {
      const h = await harness();
      const fx = await started(h);
      const first = Array.from({ length: 40 }, () =>
        h.watch.undone(fx.workoutId, S(fx, 2, 1)),
      );
      h.transport.deliver(...first.map((c) => h.transport.put(c)));
      await h.relay.idle();
      h.transport.setConnected(false);
      await h.relay.idle();
      h.transport.deliver(
        ...Array.from({ length: 100 }, () =>
          h.transport.put(h.watch.undone(fx.workoutId, S(fx, 2, 1))),
        ),
      );
      await h.relay.idle();
      const realPut = h.transport.putState.bind(h.transport);
      let dropped = false;
      h.transport.putState = async (json) => {
        await realPut(json);
        if (!dropped) {
          dropped = true;
          h.transport.setConnected(false); // drops while the repeat write is in flight
        }
      };
      h.transport.setConnected(true);
      await h.relay.idle();
      expect(h.transport.items.size).toBe(100); // nothing deleted
      expect(h.scheduler.timers.size).toBe(0); // nothing armed
      h.transport.putState = realPut;
      h.transport.setConnected(true);
      await h.relay.idle();
      const handled = new Set(handledIds(h.transport.lastState));
      for (const c of first) expect(handled.has(c.msgId)).toBe(true);
      await settle(h);
      expect(h.transport.items.size).toBe(0);
    });
  });

  describe("long workout", () => {
    it("30 exercises x 5 sets through the watch with duplicates and reordering", async () => {
      const h = await harness();
      const fx = await seedWorkout(h.store, h.writer, {
        entries: Array.from({ length: 30 }, (_, i) => ({
          name: `Exercise ${i + 1}`,
          sets: 5,
          weightG: 40_000 + i * 2_500,
        })),
      });
      await h.relay.start();
      const all = fx.setIds.flat();
      const opsBefore = h.store.getOutbox().length;
      let minute = 1;
      // Taps go in pairs delivered in reverse, and every fifth pair is delivered twice.
      for (let i = 0; i < all.length; i += 2) {
        await h.scheduler.advanceBy(60_000); // a set a minute or so
        const pair = all
          .slice(i, i + 2)
          .map((s) =>
            h.transport.put(h.watch.done(fx.workoutId, s, T(minute++ % 60))),
          );
        h.transport.deliver(...[...pair].reverse());
        if (i % 10 === 0) h.transport.deliver(...pair);
        await h.relay.idle();
        const st = h.transport.lastState;
        expect(st.upcoming[0]?.setId ?? null).toBe(all[i + 2] ?? null);
        expect(st.upcoming.length).toBe(
          Math.min(10, all.length - i - pair.length),
        );
      }
      // One extra undo/redo on the last set.
      h.transport.deliver(
        h.transport.put(h.watch.undone(fx.workoutId, nth(all, -1))),
      );
      await h.relay.idle();
      expect(h.transport.lastState.upcoming.map((u) => u.setId)).toEqual([
        all.at(-1),
      ]);
      h.transport.deliver(
        h.transport.put(h.watch.done(fx.workoutId, nth(all, -1), T(59))),
      );
      await h.relay.idle();

      expect(h.store.getOutbox().length - opsBefore).toBe(all.length + 2);
      expect(
        h.store.listSets(fx.workoutId).every((s) => s.completedAt !== null),
      ).toBe(true);
      expect(h.store.getWatchInbox()).toHaveLength(all.length + 2);
      expect(h.transport.items.size).toBe(0);
      expect(h.transport.lastState.handled).toHaveLength(WATCH_HANDLED_LIMIT);
      expect(h.transport.lastState.handled.every((r) => r.ok)).toBe(true);
      expect(h.errors).toEqual([]);
      expect(SAM).toBeTruthy();
    });
  });

  describe("previous performance", () => {
    /**
     * A finished workout with the same exercises as `today` (seedWorkout keys exercises by entry
     * index). `values[e][n]` is [weightG, reps] for set n of entry e.
     */
    async function pastWorkout(
      h: RelayHarness,
      group: number,
      startedAt: string,
      values: Array<Array<[number | null, number | null]>>,
      finished = true,
    ): Promise<WorkoutFixture> {
      const fx = await seedWorkout(h.store, h.writer, {
        group,
        startedAt,
        entries: values.map((sets, i) => ({
          name: `Lift ${i}`,
          sets: sets.length,
        })),
      });
      await h.store.transaction(async (tx) => {
        for (const [e, sets] of values.entries()) {
          for (const [n, [weightG, reps]] of sets.entries()) {
            // Complete first: completing an empty set would fill it from older history.
            await h.actions.completeSet(tx, S(fx, e, n), startedAt);
            await h.writer.patchSet(tx, S(fx, e, n), { weightG, reps });
          }
        }
        if (finished) {
          await h.writer.patchWorkout(tx, fx.workoutId, {
            finishedAt: startedAt,
          });
        }
      });
      return fx;
    }

    /** Today: lift 0 with 3 sets and lift 1 with 2 sets, everything empty unless given. */
    async function today(
      h: RelayHarness,
      entries: Array<{
        sets: number;
        weightG?: number | null;
        reps?: number | null;
      }> = [{ sets: 3 }, { sets: 2 }],
    ): Promise<WorkoutFixture> {
      return seedWorkout(h.store, h.writer, {
        group: 0x50,
        startedAt: "2026-12-15T09:00:00.000Z",
        entries: entries.map((e, i) => ({
          name: `Lift ${i}`,
          sets: e.sets,
          weightG: e.weightG === undefined ? null : e.weightG,
          reps: e.reps === undefined ? null : e.reps,
        })),
      });
    }

    it("upcoming shows the last finished workout's weight and reps for empty sets", async () => {
      const h = await harness();
      // An older workout, a newer one, and an unfinished one that must be skipped.
      await pastWorkout(h, 0x40, "2026-12-01T09:00:00.000Z", [
        [
          [50_000, 5],
          [50_000, 5],
          [50_000, 5],
        ],
        [
          [20_000, 12],
          [20_000, 12],
        ],
      ]);
      await pastWorkout(h, 0x41, "2026-12-08T09:00:00.000Z", [
        [
          [60_000, 10],
          [62_500, 8],
        ],
        [
          [22_500, 12],
          [22_500, null],
        ],
      ]);
      await pastWorkout(
        h,
        0x42,
        "2026-12-10T09:00:00.000Z",
        [[[999_000, 1]], [[999_000, 1]]],
        false,
      );
      const fx = await today(h);
      await h.relay.start();
      const up = h.transport.lastState.upcoming;
      expect(
        up.map((u) => [
          u.setId,
          u.weightG,
          u.reps,
          u.weightFromPrevious,
          u.repsFromPrevious,
        ]),
      ).toEqual([
        [S(fx, 0, 0), 60_000, 10, true, true],
        [S(fx, 0, 1), 62_500, 8, true, true],
        // The newest workout had only two sets of lift 0: no fallback to the older one.
        [S(fx, 0, 2), null, null, false, false],
        [S(fx, 1, 0), 22_500, 12, true, true],
        // A null in the previous set leaves the field empty.
        [S(fx, 1, 1), 22_500, null, true, false],
      ]);
    });

    it("never replaces values the user entered, and fills each field on its own", async () => {
      const h = await harness();
      await pastWorkout(h, 0x40, "2026-12-08T09:00:00.000Z", [
        [
          [60_000, 10],
          [60_000, 10],
          [60_000, 10],
        ],
      ]);
      const fx = await seedWorkout(h.store, h.writer, {
        group: 0x50,
        entries: [{ name: "Lift 0", sets: 3, weightG: null, reps: null }],
      });
      await h.store.transaction(async (tx) => {
        await h.writer.patchSet(tx, S(fx, 0, 0), { weightG: 70_000, reps: 3 });
        await h.writer.patchSet(tx, S(fx, 0, 1), { weightG: 70_000 });
        await h.writer.patchSet(tx, S(fx, 0, 2), { reps: 0 });
      });
      await h.relay.start();
      expect(
        h.transport.lastState.upcoming.map((u) => [
          u.weightG,
          u.reps,
          u.weightFromPrevious,
          u.repsFromPrevious,
        ]),
      ).toEqual([
        [70_000, 3, false, false],
        [70_000, 10, false, true],
        // 0 reps is an entered value, not an empty one.
        [60_000, 0, true, false],
      ]);

      for (const n of [0, 1, 2]) {
        h.transport.deliver(
          h.transport.put(h.watch.done(fx.workoutId, S(fx, 0, n), T(10 + n))),
        );
        await h.relay.idle();
      }
      expect(
        [0, 1, 2].map((n) => {
          const row = must(setRow(h, S(fx, 0, n)));
          return [row.weightG, row.reps];
        }),
      ).toEqual([
        [70_000, 3],
        [70_000, 10],
        [60_000, 0],
      ]);
    });

    it("a watch tap on an empty set logs exactly what the watch showed", async () => {
      const h = await harness();
      await pastWorkout(h, 0x40, "2026-12-08T09:00:00.000Z", [
        [
          [100_000, 5],
          [100_000, 5],
          [100_000, 5],
        ],
        [
          [20_000, 12],
          [20_000, 12],
        ],
      ]);
      const fx = await today(h);
      await h.relay.start();
      const shown = nth(h.transport.lastState.upcoming, 0);
      expect(shown.setId).toBe(S(fx, 0, 0));

      h.transport.deliver(
        h.transport.put(h.watch.done(fx.workoutId, shown.setId, T(10))),
      );
      await h.relay.idle();
      const row = must(setRow(h, shown.setId));
      expect([row.weightG, row.reps]).toEqual([shown.weightG, shown.reps]);
      // PR detection runs on the filled weight (the fake counts >= 100 kg).
      expect(row.prKinds).toEqual(["weight"]);
      expect(h.transport.lastState.lastPr).toEqual({
        setId: shown.setId,
        kinds: ["weight"],
      });
      // The filled values travel in the same outbox op as completedAt.
      const ops = opsFor(h, shown.setId);
      expect(nth(ops, -1).fields).toMatchObject({
        completedAt: T(10),
        weightG: 100_000,
        reps: 5,
        prKinds: ["weight"],
      });
      // Unticking keeps the values: they are the set's own now.
      h.transport.deliver(
        h.transport.put(h.watch.undone(fx.workoutId, shown.setId)),
      );
      await h.relay.idle();
      expect(must(setRow(h, shown.setId))).toMatchObject({
        completedAt: null,
        weightG: 100_000,
        reps: 5,
      });
      expect(nth(h.transport.lastState.upcoming, 0)).toMatchObject({
        setId: shown.setId,
        weightG: 100_000,
        reps: 5,
        weightFromPrevious: false,
        repsFromPrevious: false,
      });
    });

    it("uses only workouts that started before this one, newest by time then id", async () => {
      const h = await harness();
      // Two finished workouts at the same instant, written in different precisions. The higher
      // id (0x44) wins the tie.
      await pastWorkout(h, 0x43, "2026-12-08T09:00:00Z", [[[40_000, 4]]]);
      await pastWorkout(h, 0x44, "2026-12-08T09:00:00.000Z", [[[45_000, 5]]]);
      // Later than today's workout: never a "previous" one, even though it's finished.
      await pastWorkout(h, 0x60, "2026-12-20T09:00:00.000Z", [[[99_000, 9]]]);
      await today(h, [{ sets: 1 }]);
      await h.relay.start();
      expect(nth(h.transport.lastState.upcoming, 0)).toMatchObject({
        weightG: 45_000,
        reps: 5,
      });
    });

    it("looks up only the sets upcoming shows", async () => {
      const h = await harness();
      await pastWorkout(h, 0x40, "2026-12-08T09:00:00.000Z", [[[60_000, 10]]]);
      await today(h, [{ sets: 12 }]);
      await h.relay.start();
      expect(h.transport.lastState.upcoming).toHaveLength(10);
      expect(h.lookupPreviousPerformance.lastBatchSize).toBe(10);
    });

    it("a watch tap and a phone tap on an empty set write the same row and op", async () => {
      const watchSide = await harness();
      const phoneSide = await harness();
      const sides = [watchSide, phoneSide];
      const fxs: WorkoutFixture[] = [];
      for (const h of sides) {
        await pastWorkout(h, 0x40, "2026-12-08T09:00:00.000Z", [[[80_000, 6]]]);
        fxs.push(await today(h, [{ sets: 1 }]));
        await h.relay.start();
      }
      const [a, b] = fxs as [WorkoutFixture, WorkoutFixture];
      watchSide.transport.deliver(
        watchSide.transport.put(
          watchSide.watch.done(a.workoutId, S(a, 0, 0), T(9)),
        ),
      );
      await watchSide.relay.idle();
      await phoneSide.store.transaction((tx) =>
        phoneSide.actions.completeSet(tx, S(b, 0, 0), T(9)),
      );
      const strip = (h: RelayHarness) =>
        h.store
          .getOutbox()
          .map(({ opId: _o, createdAt: _c, seq: _s, ...rest }) => rest);
      expect(strip(watchSide)).toEqual(strip(phoneSide));
      expect(setRow(watchSide, S(a, 0, 0))).toEqual(
        setRow(phoneSide, S(b, 0, 0)),
      );
      expect(setRow(watchSide, S(a, 0, 0))).toMatchObject({
        weightG: 80_000,
        reps: 6,
      });
    });

    it("one lookup per state build for all upcoming sets, none when nothing is empty", async () => {
      const h = await harness();
      await pastWorkout(h, 0x40, "2026-12-08T09:00:00.000Z", [
        [
          [60_000, 10],
          [60_000, 10],
          [60_000, 10],
        ],
        [
          [20_000, 12],
          [20_000, 12],
        ],
      ]);
      await today(h);
      const before = h.lookupPreviousPerformance.calls;
      await h.relay.start();
      expect(h.lookupPreviousPerformance.calls - before).toBe(1);
      expect(h.transport.states).toHaveLength(1);

      const full = await harness();
      await pushDay(full);
      await full.relay.start();
      expect(full.lookupPreviousPerformance.calls).toBe(0);
    });

    it("a set with no history stays empty, and a tap gets reps_missing", async () => {
      const h = await harness();
      const fx = await today(h, [{ sets: 1 }]);
      await h.relay.start();
      expect(nth(h.transport.lastState.upcoming, 0)).toMatchObject({
        weightG: null,
        reps: null,
        weightFromPrevious: false,
        repsFromPrevious: false,
      });
      const tap = h.watch.done(fx.workoutId, S(fx, 0, 0), T(9));
      h.transport.deliver(h.transport.put(tap));
      await h.relay.idle();
      expect(h.transport.lastState.handled).toEqual([
        { msgId: tap.msgId, ok: false, reason: "reps_missing" },
      ]);
      expect(must(setRow(h, S(fx, 0, 0)))).toMatchObject({
        weightG: null,
        reps: null,
        completedAt: null,
      });
    });

    /** Last week's plank sets with these times (none for null), then today's empty ones. */
    async function plank(
      h: RelayHarness,
      lastTimes: number[] | null,
      sets: number,
    ): Promise<WorkoutFixture> {
      const seed = (group: number, startedAt: string, count: number) =>
        seedWorkout(h.store, h.writer, {
          group,
          startedAt,
          entries: [
            {
              name: "Plank",
              kind: "duration",
              sets: count,
              weightG: null,
              reps: null,
            },
          ],
        });
      if (lastTimes !== null) {
        const at = "2026-12-08T09:00:00.000Z";
        const past = await seed(0x40, at, lastTimes.length);
        await h.store.transaction(async (tx) => {
          for (const [n, durationS] of lastTimes.entries()) {
            await h.writer.patchSet(tx, S(past, 0, n), { durationS });
            await h.actions.completeSet(tx, S(past, 0, n), at);
          }
          await h.writer.patchWorkout(tx, past.workoutId, { finishedAt: at });
        });
      }
      return seed(0x50, "2026-12-15T09:00:00.000Z", sets);
    }

    it("a watch tap on an empty timed set logs the time the watch showed", async () => {
      const h = await harness();
      const fx = await plank(h, [60, 45], 3);
      await h.store.transaction((tx) =>
        h.writer.patchSet(tx, S(fx, 0, 1), { durationS: 50 }),
      );
      await h.relay.start();
      expect(
        h.transport.lastState.upcoming.map((u) => [
          u.durationS,
          u.durationFromPrevious,
        ]),
      ).toEqual([
        [60, true],
        // Entered by the user.
        [50, false],
        // Last time had only two sets.
        [null, false],
      ]);

      const setId = S(fx, 0, 0);
      const tap = h.watch.done(fx.workoutId, setId, T(10));
      h.transport.deliver(h.transport.put(tap));
      await h.relay.idle();
      expect(h.transport.lastState.handled).toEqual([
        { msgId: tap.msgId, ok: true },
      ]);
      expect(nth(opsFor(h, setId), -1).fields).toEqual({
        completedAt: T(10),
        prKinds: [],
        durationS: 60,
      });
      expect(must(setRow(h, setId))).toMatchObject({
        durationS: 60,
        weightG: null,
        reps: null,
        completedAt: T(10),
      });

      // Unticking keeps the time: it is the set's own now.
      h.transport.deliver(h.transport.put(h.watch.undone(fx.workoutId, setId)));
      await h.relay.idle();
      expect(nth(h.transport.lastState.upcoming, 0)).toMatchObject({
        setId,
        durationS: 60,
        durationFromPrevious: false,
      });
    });

    it("a tap on a timed set with no time and no history gets time_missing", async () => {
      const h = await harness();
      const fx = await plank(h, null, 1);
      await h.relay.start();
      expect(nth(h.transport.lastState.upcoming, 0)).toMatchObject({
        durationS: null,
        durationFromPrevious: false,
      });
      const opsBefore = h.store.getOutbox().length;
      const tap = h.watch.done(fx.workoutId, S(fx, 0, 0), T(9));
      h.transport.deliver(h.transport.put(tap));
      await h.relay.idle();
      expect(h.transport.lastState.handled).toEqual([
        { msgId: tap.msgId, ok: false, reason: "time_missing" },
      ]);
      expect(must(setRow(h, S(fx, 0, 0)))).toMatchObject({
        durationS: null,
        completedAt: null,
      });
      expect(h.store.getOutbox()).toHaveLength(opsBefore);
    });
  });

  describe("parseWatchCommand", () => {
    it("normalizes IDs to lowercase", () => {
      const m = id(1, 1).toUpperCase();
      const r = parseWatchCommand({
        path: `/lite/v1/cmd/${m}`,
        data: JSON.stringify({
          v: 1,
          msgId: m,
          t: "setUndone",
          workoutId: id(1, 2).toUpperCase(),
          setId: id(1, 3).toUpperCase(),
        }),
      });
      expect(r).toEqual({
        kind: "command",
        command: {
          v: 1,
          msgId: id(1, 1),
          t: "setUndone",
          workoutId: id(1, 2),
          setId: id(1, 3),
        },
      });
    });
  });
}

import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  assertSideOf,
  chooseSetSides,
  copyFriendWorkoutToActiveWorkout,
  createLocalWriter,
  createNodeSqliteDriver,
  createRoutine,
  deleteSet,
  dropOpenSets,
  finishWorkout,
  type LocalWriter,
  libraryExerciseId,
  logSide,
  MemorySyncStore,
  migrateSqliteSchema,
  patchSetAndRecomputeExercisePrs,
  readExerciseProgress,
  readFriendCompare,
  readFriendProfile,
  readGroupActivityLeaderboard,
  readGroupExerciseLeaderboard,
  readLastSetWasSplit,
  readSelfHome,
  readSelfWorkoutDetail,
  readSide,
  recomputeAllPrs,
  removeExerciseEntry,
  SetStaysEvenError,
  SideLoggedError,
  SideMissingError,
  type SideName,
  type Sides,
  type SplitFields,
  SQLITE_MIGRATIONS,
  type SqlDatabase,
  SqliteSyncStore,
  type SyncStore,
  saveFriendWorkoutAsRoutine,
  setSetType,
  startWorkoutFromRoutine,
  type Uuid,
} from "../index.ts";
import { createPrLoaders } from "../workout/recount.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
/** Counts one side by default. */
const LUNGE = libraryExerciseId("Barbell_Bench_Press_-_Medium_Grip");
/** Counts both sides by default. */
const CURL = libraryExerciseId("Dumbbell_Bicep_Curl");
const NOW_MS = Date.parse("2026-12-20T12:00:00.000Z");

let seq = 0;
const nextId = (): Uuid =>
  `0193c8a1-0000-7000-9000-${(++seq).toString(16).padStart(12, "0")}`;
const sam = createLocalWriter({ ownerId: SAM, generateId: nextId });
const ria = createLocalWriter({ ownerId: RIA, generateId: nextId });

async function openSqlite() {
  const db = createNodeSqliteDriver(new DatabaseSync(":memory:"));
  const store = await SqliteSyncStore.open(db);
  await store.transaction((tx) =>
    tx.setMetadata({
      owners: [
        { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
        {
          userId: RIA,
          self: false,
          displayName: "Ria",
          friendsSince: "2026-01-01T00:00:00.000Z",
        },
      ],
    }),
  );
  return { db, store };
}

const at = (day: number, minute: number) =>
  `2026-12-${String(day).padStart(2, "0")}T09:${String(minute).padStart(2, "0")}:00.000Z`;

type Lift = [number, number];
/** One lift is an even set. Two are the left, then the right, logged in that order. */
type SetSpec = [Lift] | [Lift, Lift];

function fieldsOf(spec: SetSpec, day: number, minute: number): SplitFields {
  const [[weightG, reps], right] = spec;
  return {
    weightG,
    reps,
    completedAt: at(day, minute),
    side: right ? "left" : null,
    otherWeightG: right?.[0] ?? null,
    otherReps: right?.[1] ?? null,
    otherCompletedAt: right ? at(day, minute + 1) : null,
  };
}

/** Logs a workout with one exercise, finished unless `open`. */
async function log(
  store: SyncStore,
  writer: LocalWriter,
  day: number,
  exerciseId: Uuid,
  sets: (SetSpec | SplitFields)[],
  options: { open?: boolean; sides?: Sides } = {},
) {
  const workoutId = nextId();
  const entryId = nextId();
  const setIds: Uuid[] = [];
  await store.transaction(async (tx) => {
    await writer.createWorkout(tx, workoutId, {
      title: `Day ${day}`,
      startedAt: at(day, 0),
      finishedAt: options.open ? null : at(day, 59),
    });
    await writer.createEntry(tx, entryId, {
      workoutId,
      exerciseId,
      position: 0,
      ...(options.sides ? { sides: options.sides } : {}),
    });
    for (const [position, spec] of sets.entries()) {
      const id = nextId();
      setIds.push(id);
      await writer.createSet(tx, id, {
        workoutId,
        entryId,
        position,
        ...(Array.isArray(spec) ? fieldsOf(spec, day, position * 3 + 1) : spec),
      });
    }
  });
  return { workoutId, entryId, setIds };
}

const PLANNED: SplitFields = {
  weightG: 20_000,
  reps: 8,
  completedAt: null,
  side: null,
  otherWeightG: null,
  otherReps: null,
  otherCompletedAt: null,
};

const LEFT_RIGHT: SetSpec = [
  [20_000, 8],
  [17_500, 6],
];
const planned = (left: Lift, right: Lift) => ({
  side: "left",
  weightG: left[0],
  reps: left[1],
  completedAt: null,
  otherWeightG: right[0],
  otherReps: right[1],
  otherCompletedAt: null,
  prKinds: [],
});

const setsOf = (store: SyncStore, workoutId: Uuid) =>
  store.transaction(async (tx) =>
    (await tx.listSetsByWorkout(workoutId)).sort(
      (a, b) => a.position - b.position,
    ),
  );

/** Runs `check` on both stores, so SQL and `SyncStoreTx` loaders must agree. */
async function onBothStores(
  check: (store: SyncStore, db: SqlDatabase | null) => Promise<void>,
) {
  const { db, store } = await openSqlite();
  await check(store, db);
  await check(new MemorySyncStore(), null);
}

describe("migration 11", () => {
  it("adds a side to the watch inbox and keeps its rows", async () => {
    const db = createNodeSqliteDriver(new DatabaseSync(":memory:"));
    await migrateSqliteSchema(db, SQLITE_MIGRATIONS.slice(0, 10));
    await db.run(
      "INSERT INTO watch_inbox (msg_id, set_id, ok, reason, handled_at) VALUES (?, ?, 1, NULL, 0)",
      [nextId(), nextId()],
    );
    await migrateSqliteSchema(db, SQLITE_MIGRATIONS.slice(0, 11));
    expect(await db.all("SELECT ok, side FROM watch_inbox")).toEqual([
      { ok: 1, side: null },
    ]);
  });
});

describe("a split set in volume and history", () => {
  it("adds both sides once, whatever the entry's sides says", async () => {
    const { db, store } = await openSqlite();
    // 20 x 8 left and 17.5 x 6 right, 265 kg.
    const split: SetSpec = [
      [20_000, 8],
      [17_500, 6],
    ];
    const one = await log(store, sam, 18, LUNGE, [split], { sides: 1 });
    const two = await log(store, sam, 19, LUNGE, [split], { sides: 2 });
    await log(store, ria, 19, LUNGE, [split]);

    for (const { workoutId } of [one, two]) {
      const detail = await readSelfWorkoutDetail(db, {
        ownerId: SAM,
        workoutId,
      });
      expect(detail?.totalVolumeG).toBe(265_000);
      expect(detail?.entries[0]?.sets[0]).toMatchObject({
        side: "left",
        weightG: 20_000,
        otherWeightG: 17_500,
        otherReps: 6,
      });
    }
    const progress = await readExerciseProgress(db, {
      ownerId: SAM,
      exerciseId: LUNGE,
      nowMs: NOW_MS,
      range: "all",
    });
    expect(progress.points.map((p) => p.totalVolumeG)).toEqual([
      265_000, 265_000,
    ]);
    expect(progress.summary.bestSetVolumeG).toBe(265_000);
    const home = await readSelfHome(db, { ownerId: SAM, nowMs: NOW_MS });
    expect(home.recentWorkouts.map((w) => w.totalVolumeG)).toEqual([
      265_000, 265_000,
    ]);
    expect(home.recentWorkouts[0]?.totalSets).toBe(1);
    const board = await readGroupActivityLeaderboard(db, { nowMs: NOW_MS });
    expect(
      board.entries.map((e) => [e.owner.displayName, e.totalVolumeG]),
    ).toEqual([
      ["Sam", 530_000],
      ["Ria", 265_000],
    ]);
  });

  it("was last done when its later side was", async () => {
    const { db, store } = await openSqlite();
    const both: SetSpec = [
      [20_000, 8],
      [20_000, 8],
    ];
    await log(store, sam, 18, LUNGE, [both]);
    await log(store, ria, 18, LUNGE, [both]);
    const options = { nowMs: NOW_MS };
    const board = await readGroupExerciseLeaderboard(db, {
      exerciseId: LUNGE,
      ...options,
    });
    const compare = await readFriendCompare(db, {
      selfId: SAM,
      friendId: RIA,
      range: "all",
      ...options,
    });
    const shared = compare?.sharedExercises[0];
    expect([
      ...board.entries.map((e) => e.lastPerformedAt),
      shared?.self.lastPerformedAt,
      shared?.friend.lastPerformedAt,
    ]).toEqual(Array(4).fill(at(18, 2)));
  });

  it("ranks by the better side, even when it was logged second", async () => {
    const { db, store } = await openSqlite();
    await log(store, sam, 18, LUNGE, [[[21_000, 8]]]);
    await log(store, ria, 18, LUNGE, [
      [
        [20_000, 8],
        [22_500, 8],
      ],
    ]);
    const board = await readGroupExerciseLeaderboard(db, {
      exerciseId: LUNGE,
      nowMs: NOW_MS,
    });
    expect(
      board.entries.map((e) => [e.owner.displayName, e.bestWeightG]),
    ).toEqual([
      ["Ria", 22_500],
      ["Sam", 21_000],
    ]);
    expect(board.entries[0]?.bestSet).toMatchObject({
      weightG: 22_500,
      reps: 8,
    });
    const profile = await readFriendProfile(db, {
      friendId: RIA,
      nowMs: NOW_MS,
    });
    expect(profile?.topExercisePrs[0]).toMatchObject({
      weightG: 22_500,
      reps: 8,
      achievedAt: at(18, 2),
    });
    const compare = await readFriendCompare(db, {
      selfId: SAM,
      friendId: RIA,
      nowMs: NOW_MS,
      range: "all",
    });
    expect(compare?.sharedExercises[0]?.friend.bestWeightG).toBe(22_500);
    expect(board.entries[0]?.bestSet?.completedAt).toBe(at(18, 2));
  });

  it("gives a tied best lift to the set finished first", async () => {
    const { db, store } = await openSqlite();
    const split = {
      ...fieldsOf(
        [
          [20_000, 8],
          [20_000, 8],
        ],
        18,
        1,
      ),
      otherCompletedAt: at(18, 9),
    };
    await log(store, ria, 18, CURL, [split, [[20_000, 8]]]);
    const profile = await readFriendProfile(db, {
      friendId: RIA,
      nowMs: NOW_MS,
    });
    expect(profile?.topExercisePrs[0]?.achievedAt).toBe(at(18, 4));
  });
});

describe("records with split sets", () => {
  const recompute = (store: SyncStore) =>
    store.transaction((tx) => recomputeAllPrs(tx, sam, SAM));
  const kinds = async (store: SyncStore, workoutId: Uuid) =>
    (await setsOf(store, workoutId)).map((s) => s.prKinds);

  it("takes weight from either side", async () => {
    await onBothStores(async (store) => {
      await log(store, sam, 1, CURL, [[[20_000, 8]]]);
      const b = await log(store, sam, 2, CURL, [
        [
          [17_500, 8],
          [22_500, 8],
        ],
      ]);
      await recompute(store);
      // 320 kg both times, so no volume record.
      expect(await kinds(store, b.workoutId)).toEqual([["weight", "oneRm"]]);
    });
  });

  it("gives no volume record for splitting the same work on a x1 exercise", async () => {
    await onBothStores(async (store) => {
      await log(store, sam, 1, LUNGE, [[[20_000, 8]]]);
      const same = await log(store, sam, 2, LUNGE, [
        [
          [20_000, 8],
          [20_000, 8],
        ],
      ]);
      const more = await log(store, sam, 3, LUNGE, [
        [
          [20_000, 8],
          [20_000, 9],
        ],
      ]);
      await recompute(store);
      expect(await kinds(store, same.workoutId)).toEqual([[]]);
      expect(await kinds(store, more.workoutId)).toEqual([
        ["oneRm", "volume", "reps"],
      ]);
    });
  });

  it("gives an even set no volume record for a split after it", async () => {
    await onBothStores(async (store, db) => {
      await log(store, sam, 1, LUNGE, [[[20_000, 10]]]);
      const heavier = { ...PLANNED, reps: 11 };
      const w = await log(
        store,
        sam,
        2,
        LUNGE,
        [[[20_000, 8]], PLANNED, { ...heavier, completedAt: at(2, 20) }],
        { open: true },
      );
      await store.transaction((tx) =>
        chooseSetSides(tx, sam, db, {
          ownerId: SAM,
          setId: w.setIds[1] as Uuid,
          choice: "both",
        }),
      );
      // Its 160 kg counts as 320 now, and last time's 200 as 400.
      const expected = [[], [], ["oneRm", "volume", "reps"]];
      expect(await kinds(store, w.workoutId)).toEqual(expected);
      expect(await recompute(store)).toBe(0);
      await store.transaction(async (tx) => {
        const set = await tx.getSet(w.setIds[1] as Uuid);
        if (!set) throw new Error("missing set");
        const own = readSide(set, "left") ?? set;
        await patchSetAndRecomputeExercisePrs(tx, sam, set, {
          patch: logSide(set, "left", {
            weightG: own.weightG,
            reps: own.reps,
            completedAt: at(2, 30),
          }),
          alwaysIncludePrKinds: true,
          ...createPrLoaders(db),
        });
      });
      expect(await kinds(store, w.workoutId)).toEqual(expected);
      expect(await recompute(store)).toBe(0);
    });
  });

  it("recounts the logged sets when a split leaves the entry at x2", async () => {
    await onBothStores(async (store, db) => {
      await log(store, sam, 1, LUNGE, [[[20_000, 10]]]);
      const w = await log(store, sam, 2, LUNGE, [[[20_000, 8]], PLANNED], {
        open: true,
        sides: 2,
      });
      await recompute(store);
      expect(await kinds(store, w.workoutId)).toEqual([["volume"], []]);
      await store.transaction((tx) =>
        chooseSetSides(tx, sam, db, {
          ownerId: SAM,
          setId: w.setIds[1] as Uuid,
          choice: "both",
        }),
      );
      expect(await kinds(store, w.workoutId)).toEqual([[], []]);
      expect(await recompute(store)).toBe(0);
    });
  });

  it("goes by the logged side of a row that isn't swapped yet", async () => {
    await onBothStores(async (store, db) => {
      await log(store, sam, 1, CURL, [[[17_000, 6]]]);
      const old = await log(store, sam, 2, CURL, [
        {
          ...fieldsOf(
            [
              [30_000, 8],
              [18_000, 7],
            ],
            2,
            1,
          ),
          completedAt: null,
        },
      ]);
      const next = await log(store, sam, 3, CURL, [PLANNED], { open: true });
      const earnedPrKinds = await store.transaction(async (tx) => {
        const set = await tx.getSet(next.setIds[0] as Uuid);
        if (!set) throw new Error("missing set");
        return patchSetAndRecomputeExercisePrs(tx, sam, set, {
          patch: { completedAt: at(3, 1) },
          alwaysIncludePrKinds: true,
          ...createPrLoaders(db),
        });
      });
      const all = ["weight", "oneRm", "volume", "reps"];
      expect(earnedPrKinds).toEqual(all);
      await recompute(store);
      expect(await kinds(store, next.workoutId)).toEqual([all]);
      // 126 kg on one side isn't more than 102 kg on both.
      expect(await kinds(store, old.workoutId)).toEqual([
        ["weight", "oneRm", "reps"],
      ]);
    });
  });

  it("counts an even set as both sides after a left only one", async () => {
    await onBothStores(async (store) => {
      const leftOnly = {
        ...PLANNED,
        side: "leftOnly" as const,
        completedAt: at(1, 1),
      };
      await log(store, sam, 1, LUNGE, [leftOnly]);
      const even = await log(store, sam, 2, LUNGE, [[[20_000, 8]]]);
      const again = await log(store, sam, 3, LUNGE, [[[20_000, 8]]]);
      await recompute(store);
      expect(await kinds(store, even.workoutId)).toEqual([["volume"]]);
      expect(await kinds(store, again.workoutId)).toEqual([[]]);
    });
  });

  it("patchSetAndRecomputeExercisePrs logs one side and says what it earned", async () => {
    await onBothStores(async (store, db) => {
      await log(store, sam, 1, CURL, [[[20_000, 8]]]);
      const { workoutId, setIds } = await log(
        store,
        sam,
        2,
        CURL,
        [{ ...PLANNED, side: "left", otherWeightG: 22_500, otherReps: 8 }],
        { open: true },
      );
      const setId = setIds[0] as Uuid;
      const complete = (side: SideName | null, minute: number) =>
        store.transaction(async (tx) => {
          const set = await tx.getSet(setId);
          if (!set) throw new Error("missing set");
          assertSideOf(set, side);
          const own = (side === null ? null : readSide(set, side)) ?? set;
          return patchSetAndRecomputeExercisePrs(tx, sam, set, {
            patch:
              side === null
                ? { completedAt: at(2, minute) }
                : logSide(set, side, {
                    weightG: own.weightG,
                    reps: own.reps,
                    completedAt: at(2, minute),
                  }),
            alwaysIncludePrKinds: true,
            ...createPrLoaders(db),
          });
        });
      await expect(complete(null, 1)).rejects.toThrow(SideMissingError);
      expect(await complete("left", 1)).toEqual([]);
      const records = ["weight", "oneRm", "volume"];
      expect(await complete("right", 2)).toEqual(records);
      expect((await setsOf(store, workoutId))[0]).toMatchObject({
        side: "left",
        completedAt: at(2, 1),
        otherCompletedAt: at(2, 2),
        prKinds: records,
      });
    });
  });
});

describe("chooseSetSides", () => {
  it("splits the later open sets too and turns a x1 entry to x2", async () => {
    await onBothStores(async (store, db) => {
      const logged = fieldsOf([[20_000, 8]], 5, 1);
      const w = await log(store, sam, 5, LUNGE, [logged, PLANNED, PLANNED], {
        open: true,
      });
      const choose = (n: number, choice: "both" | "even") =>
        store.transaction((tx) =>
          chooseSetSides(tx, sam, db, {
            ownerId: SAM,
            setId: w.setIds[n] as Uuid,
            choice,
          }),
        );
      const entrySides = () =>
        store.transaction(async (tx) => (await tx.getEntry(w.entryId))?.sides);

      expect(await choose(1, "both")).toEqual({
        updatedSetIds: w.setIds.slice(1),
        turnedToBothSides: true,
      });
      expect((await setsOf(store, w.workoutId)).map((s) => s.side)).toEqual([
        null,
        "left",
        "left",
      ]);
      expect(await entrySides()).toBe(2);
      // Once it has a split set, a choice of x1 stays.
      await store.transaction((tx) =>
        sam.patchEntry(tx, w.entryId, { sides: 1 }),
      );
      expect((await choose(0, "both")).turnedToBothSides).toBe(false);
      expect(await entrySides()).toBe(1);

      // The first was logged even, so both its sides are.
      await expect(choose(0, "even")).rejects.toThrow(SideLoggedError);
      expect(await choose(1, "even")).toMatchObject({
        updatedSetIds: w.setIds.slice(1),
      });
      expect((await setsOf(store, w.workoutId)).map((s) => s.side)).toEqual([
        "left",
        null,
        null,
      ]);
    });
  });
});

describe("sets that stay even", () => {
  const choose = (
    store: SyncStore,
    db: SqlDatabase | null,
    setId: Uuid | undefined,
    choice: "both" | "leftOnly" | "even",
  ) =>
    store.transaction((tx) =>
      chooseSetSides(tx, sam, db, {
        ownerId: SAM,
        setId: setId as Uuid,
        choice,
      }),
    );

  it("splits past a drop and refuses to split one", async () => {
    await onBothStores(async (store, db) => {
      const w = await log(store, sam, 5, CURL, [PLANNED, PLANNED, PLANNED], {
        open: true,
      });
      await store.transaction((tx) =>
        sam.patchSet(tx, w.setIds[1] as Uuid, { type: "drop" }),
      );
      await choose(store, db, w.setIds[0], "both");
      expect((await setsOf(store, w.workoutId)).map((s) => s.side)).toEqual([
        "left",
        null,
        "left",
      ]);
      await expect(choose(store, db, w.setIds[1], "both")).rejects.toThrow(
        SetStaysEvenError,
      );
      await choose(store, db, w.setIds[1], "even");
    });
  });

  const toDrop = (
    store: SyncStore,
    db: SqlDatabase | null,
    setId: Uuid | undefined,
  ) =>
    store.transaction((tx) =>
      setSetType(tx, sam, db, {
        ownerId: SAM,
        setId: setId as Uuid,
        type: "drop",
      }),
    );

  it("joins an open split set that becomes a drop, and keeps a logged one", async () => {
    await onBothStores(async (store, db) => {
      const open = { ...PLANNED, side: "left" as const };
      const w = await log(store, sam, 5, CURL, [LEFT_RIGHT, open], {
        open: true,
      });
      for (const id of w.setIds) await toDrop(store, db, id);
      expect(await setsOf(store, w.workoutId)).toMatchObject([
        { type: "drop", side: "left", otherWeightG: 17_500 },
        { ...PLANNED, type: "drop" },
      ]);
    });
  });

  it("recounts volume as entered when a x1 exercise loses its last split set", async () => {
    await onBothStores(async (store, db) => {
      for (const join of [
        (id: Uuid | undefined) => choose(store, db, id, "even"),
        (id: Uuid | undefined) => toDrop(store, db, id),
        (id: Uuid | undefined) =>
          store.transaction((tx) =>
            deleteSet(tx, sam, db, { ownerId: SAM, setId: id as Uuid }),
          ),
        (_: Uuid | undefined, workoutId: Uuid) =>
          store.transaction((tx) => dropOpenSets(tx, sam, workoutId, db)),
      ]) {
        // An exercise of its own, so the two rounds don't share a history.
        const exerciseId = nextId();
        await log(store, sam, 1, exerciseId, [[[20_000, 8]]], { sides: 2 });
        const open = { ...PLANNED, side: "left" as const };
        const w = await log(store, sam, 2, exerciseId, [[[20_000, 9]], open], {
          open: true,
          sides: 1,
        });
        const kinds = async () =>
          (await setsOf(store, w.workoutId))[0]?.prKinds;
        await store.transaction((tx) => recomputeAllPrs(tx, sam, SAM));
        expect(await kinds()).toEqual(["oneRm", "volume", "reps"]);
        await join(w.setIds[1], w.workoutId);
        // 180 kg at x1 against 320 at x2.
        expect(await kinds()).toEqual(["oneRm", "reps"]);
      }
    });
  });

  it("recounts volume as entered when the x1 exercise's other entry goes with its split set", async () => {
    await onBothStores(async (store, db) => {
      const exerciseId = nextId();
      await log(store, sam, 1, exerciseId, [[[20_000, 8]]], { sides: 2 });
      const w = await log(store, sam, 2, exerciseId, [[[20_000, 9]]], {
        open: true,
        sides: 1,
      });
      const entryId = nextId();
      await store.transaction(async (tx) => {
        await sam.createEntry(tx, entryId, {
          workoutId: w.workoutId,
          exerciseId,
          position: 1,
          sides: 1,
        });
        await sam.createSet(tx, nextId(), {
          ...PLANNED,
          workoutId: w.workoutId,
          entryId,
          position: 0,
          side: "left",
        });
        await recomputeAllPrs(tx, sam, SAM);
      });
      const kinds = async () => (await setsOf(store, w.workoutId))[0]?.prKinds;
      expect(await kinds()).toContain("volume");
      expect(
        await store.transaction((tx) =>
          removeExerciseEntry(tx, sam, db, { ownerId: SAM, entryId }),
        ),
      ).toMatchObject({ recomputedPrs: true, patchedPrSetCount: 1 });
      expect(await kinds()).toEqual(["oneRm", "reps"]);
    });
  });

  it("recounts the x1 entry when a split set goes from another entry at x2", async () => {
    await onBothStores(async (store, db) => {
      const removals = [
        (setId: Uuid) => toDrop(store, db, setId),
        (setId: Uuid) => choose(store, db, setId, "even"),
        (setId: Uuid) =>
          store.transaction((tx) =>
            deleteSet(tx, sam, db, { ownerId: SAM, setId }),
          ),
        (_: Uuid, workoutId: Uuid) =>
          store.transaction((tx) => dropOpenSets(tx, sam, workoutId, db)),
        (_: Uuid, _workoutId: Uuid, entryId: Uuid) =>
          store.transaction((tx) =>
            removeExerciseEntry(tx, sam, db, { ownerId: SAM, entryId }),
          ),
      ];
      for (const remove of removals) {
        const exerciseId = nextId();
        // 320 kg from both sides, 160 as entered.
        await log(store, sam, 1, exerciseId, [[[20_000, 8]]], { sides: 1 });
        const w = await log(store, sam, 2, exerciseId, [[[20_000, 8]]], {
          open: true,
          sides: 2,
        });
        const add = async (
          position: number,
          sides: Sides,
          set: SplitFields,
        ) => {
          const entryId = nextId();
          const setId = nextId();
          await store.transaction(async (tx) => {
            const { workoutId } = w;
            await sam.createEntry(tx, entryId, {
              workoutId,
              exerciseId,
              position,
              sides,
            });
            await sam.createSet(tx, setId, {
              ...set,
              workoutId,
              entryId,
              position: 0,
            });
          });
          return { entryId, setId };
        };
        // 340 kg from both sides beats 320. 170 as entered doesn't.
        const single = await add(1, 1, {
          ...PLANNED,
          weightG: 10_000,
          reps: 17,
          completedAt: at(2, 9),
        });
        const split = await add(2, 2, { ...PLANNED, side: "left" });
        await store.transaction((tx) => recomputeAllPrs(tx, sam, SAM));
        const kinds = (id: Uuid | undefined) =>
          store.transaction(
            async (tx) => (await tx.getSet(id as Uuid))?.prKinds,
          );
        expect(await kinds(w.setIds[0])).toEqual([]);
        expect(await kinds(single.setId)).toContain("volume");
        const opsOf = async (id: Uuid | undefined) =>
          (await store.transaction((tx) => tx.listOutbox())).filter(
            (op) => op.rowId === id,
          ).length;
        const ops = await opsOf(w.setIds[0]);
        await remove(split.setId, w.workoutId, split.entryId);
        expect(await kinds(w.setIds[0])).toEqual([]);
        // Another device must not see a record come and go.
        expect(await opsOf(w.setIds[0])).toBe(ops);
        expect(await kinds(single.setId)).toEqual(["reps"]);
      }
    });
  });

  it("leaves a later workout's records alone when an open split set goes", async () => {
    await onBothStores(async (store, db) => {
      const exerciseId = nextId();
      await log(store, sam, 1, exerciseId, [[[20_000, 8]]], { sides: 1 });
      // Split and joined again, so it's at x2 without a record for the turn.
      const later = await log(
        store,
        sam,
        3,
        exerciseId,
        [[[20_000, 8]], PLANNED],
        { open: true, sides: 1 },
      );
      await choose(store, db, later.setIds[1], "both");
      await choose(store, db, later.setIds[1], "even");
      const earlier = await log(
        store,
        sam,
        2,
        exerciseId,
        [[[20_000, 8]], { ...PLANNED, side: "left" }],
        { sides: 1 },
      );
      await store.transaction((tx) =>
        deleteSet(tx, sam, db, {
          ownerId: SAM,
          setId: earlier.setIds[1] as Uuid,
        }),
      );
      expect((await setsOf(store, later.workoutId))[0]?.prKinds).toEqual([]);
    });
  });

  it("starts a drop even though the routine has a right side for it", async () => {
    const { db, store } = await openSqlite();
    const source = await log(store, sam, 18, CURL, [LEFT_RIGHT, LEFT_RIGHT]);
    await toDrop(store, db, source.setIds[1]);
    const routineId = nextId();
    const workoutId = nextId();
    await store.transaction(async (tx) => {
      await saveFriendWorkoutAsRoutine(tx, sam, db, {
        ownerId: SAM,
        sourceWorkoutId: source.workoutId,
        routineId,
        nextId,
      });
      await startWorkoutFromRoutine(tx, sam, db, {
        ownerId: SAM,
        routineId,
        workoutId,
        startedAt: at(19, 0),
        nextId,
      });
    });
    expect(await setsOf(store, workoutId)).toMatchObject([
      planned([20_000, 8], [17_500, 6]),
      { type: "drop", side: null },
    ]);
  });

  it("doesn't let a last drop start the next workout even", async () => {
    const { db, store } = await openSqlite();
    const w = await log(store, sam, 18, CURL, [LEFT_RIGHT, [[10_000, 12]]]);
    const wasSplit = () =>
      readLastSetWasSplit(db, { ownerId: SAM, exerciseId: CURL });
    expect(await wasSplit()).toBe(false);
    await toDrop(store, db, w.setIds[1]);
    expect(await wasSplit()).toBe(true);
  });

  const createSledPush = async (store: SyncStore) => {
    const id = nextId();
    await store.transaction((tx) =>
      sam.createCustomExercise(tx, id, {
        name: "Sled push",
        kind: "distanceDuration",
        equipment: "other",
        primaryMuscles: ["quadriceps"],
        secondaryMuscles: [],
      } as never),
    );
    return id;
  };

  it("starts timed and distance sets even though the routine has a right side for them", async () => {
    const { db, store } = await openSqlite();
    const exerciseIds = [
      libraryExerciseId("Plank"),
      await createSledPush(store),
      CURL,
    ];
    const routineId = nextId();
    const workoutId = nextId();
    const set = { weightG: 20_000, reps: 8 };
    await store.transaction(async (tx) => {
      await createRoutine(tx, sam, db, {
        ownerId: SAM,
        routineId,
        name: "Mixed",
        exercises: exerciseIds.map((exerciseId) => ({
          exerciseId,
          supersetGroup: null,
          restSeconds: null,
          notes: null,
          sets: [{ ...set, type: "normal", durationS: 30, distanceM: null }],
        })),
        rightSides: exerciseIds.map((exerciseId) => ({
          ...set,
          exerciseId,
          setNumber: 1,
          rightWeightG: 17_500,
          rightReps: 6,
        })),
      });
      await startWorkoutFromRoutine(tx, sam, db, {
        ownerId: SAM,
        routineId,
        workoutId,
        startedAt: at(19, 0),
        nextId,
      });
    });
    const entries = await store.transaction((tx) =>
      tx.listEntriesByWorkout(workoutId),
    );
    const sets = await setsOf(store, workoutId);
    const sideOf = (exerciseId: Uuid) => {
      const entry = entries.find((e) => e.exerciseId === exerciseId);
      return sets.find((s) => s.entryId === entry?.id)?.side;
    };
    expect(exerciseIds.map(sideOf)).toEqual([null, null, "left"]);
  });

  it("refuses to split a timed or distance set", async () => {
    await onBothStores(async (store, db) => {
      const custom = await createSledPush(store);
      for (const exerciseId of [libraryExerciseId("Plank"), custom]) {
        const w = await log(store, sam, 5, exerciseId, [PLANNED], {
          open: true,
        });
        for (const choice of ["both", "leftOnly"] as const)
          await expect(choose(store, db, w.setIds[0], choice)).rejects.toThrow(
            SetStaysEvenError,
          );
        expect((await setsOf(store, w.workoutId))[0]?.side).toBeNull();
      }
    });
  });
});

describe("finishing with a side open", () => {
  it("keeps the side that was done and deletes sets with nothing logged", async () => {
    await onBothStores(async (store) => {
      const half: SplitFields = {
        ...PLANNED,
        side: "right",
        completedAt: at(5, 1),
        otherWeightG: 17_500,
        otherReps: 6,
      };
      const w = await log(
        store,
        sam,
        5,
        CURL,
        [half, { ...PLANNED, side: "left", otherWeightG: 20_000 }],
        { open: true },
      );
      await store.transaction((tx) => dropOpenSets(tx, sam, w.workoutId));
      const sets = await setsOf(store, w.workoutId);
      expect(sets).toHaveLength(1);
      expect(sets[0]).toMatchObject({
        id: w.setIds[0],
        side: "rightOnly",
        weightG: 20_000,
        reps: 8,
        completedAt: at(5, 1),
        otherWeightG: null,
        otherReps: null,
        otherCompletedAt: null,
      });
    });
  });
});

describe("finishing with a drop logged but not its set", () => {
  it("puts the drop in the place of its set", async () => {
    await onBothStores(async (store) => {
      const w = await log(
        store,
        sam,
        5,
        LUNGE,
        [[[60_000, 8]], PLANNED, [[50_000, 8]]],
        { open: true },
      );
      const [first, , drop] = w.setIds;
      await store.transaction(async (tx) => {
        await sam.patchSet(tx, drop as Uuid, { type: "drop" });
        await finishWorkout(tx, sam, w.workoutId, at(5, 30));
      });
      expect(
        (await setsOf(store, w.workoutId)).map((s) => [s.id, s.type]),
      ).toEqual([
        [first, "normal"],
        [drop, "normal"],
      ]);
    });
  });

  it.each(["warmup", "failure"] as const)("keeps a %s's type", async (type) => {
    await onBothStores(async (store) => {
      const w = await log(
        store,
        sam,
        5,
        LUNGE,
        [[[60_000, 8]], PLANNED, [[50_000, 8]]],
        { open: true },
      );
      const [first, head, drop] = w.setIds;
      await store.transaction(async (tx) => {
        await sam.patchSet(tx, head as Uuid, { type });
        await sam.patchSet(tx, drop as Uuid, {
          type: "drop",
          prKinds: ["weight"],
        });
        await finishWorkout(tx, sam, w.workoutId, at(5, 30));
      });
      expect(
        (await setsOf(store, w.workoutId)).map((s) => [s.id, s.type]),
      ).toEqual([
        [first, "normal"],
        [drop, type],
      ]);
      const kept = (await setsOf(store, w.workoutId))[1];
      expect(kept?.prKinds).toEqual(type === "warmup" ? [] : ["weight"]);
    });
  });
});

describe("starting split again", () => {
  it("copies a friend's split sets with their sides and nothing logged", async () => {
    const { db, store } = await openSqlite();
    const only: SplitFields = {
      ...PLANNED,
      side: "rightOnly",
      completedAt: at(18, 9),
    };
    const source = await log(store, ria, 18, CURL, [
      LEFT_RIGHT,
      [[15_000, 12]],
      only,
    ]);
    const workoutId = nextId();
    await store.transaction((tx) =>
      copyFriendWorkoutToActiveWorkout(tx, sam, db, {
        ownerId: SAM,
        sourceWorkoutId: source.workoutId,
        workoutId,
        startedAt: at(19, 0),
        nextId,
      }),
    );
    const sets = await setsOf(store, workoutId);
    expect(sets[0]).toMatchObject(planned([20_000, 8], [17_500, 6]));
    expect(sets[1]).toMatchObject({ side: null, weightG: 15_000, reps: 12 });
    expect(sets[2]).toMatchObject({ side: "rightOnly", completedAt: null });
  });

  it("copies a friend's drop and timed sets even, with the left side's numbers", async () => {
    const { db, store } = await openSqlite();
    const swapped = { ...fieldsOf(LEFT_RIGHT, 18, 1), side: "right" as const };
    const curls = await log(store, ria, 18, CURL, [LEFT_RIGHT, swapped]);
    await store.transaction((tx) =>
      ria.patchSet(tx, curls.setIds[1] as Uuid, { type: "drop" }),
    );
    const planks = await log(store, ria, 17, libraryExerciseId("Plank"), [
      LEFT_RIGHT,
    ]);
    const copy = async (sourceWorkoutId: Uuid) => {
      const workoutId = nextId();
      await store.transaction((tx) =>
        copyFriendWorkoutToActiveWorkout(tx, sam, db, {
          ownerId: SAM,
          sourceWorkoutId,
          workoutId,
          startedAt: at(19, 0),
          nextId,
        }),
      );
      const sets = await setsOf(store, workoutId);
      // Another copy can't start while one is open.
      await store.transaction((tx) => sam.deleteRow(tx, "workout", workoutId));
      return sets;
    };
    expect(await copy(curls.workoutId)).toMatchObject([
      planned([20_000, 8], [17_500, 6]),
      { ...PLANNED, type: "drop", weightG: 17_500, reps: 6 },
    ]);
    expect(await copy(planks.workoutId)).toMatchObject([PLANNED]);
  });

  it("goes through a routine and back into a workout", async () => {
    const { db, store } = await openSqlite();
    const source = await log(store, ria, 18, CURL, [
      [[15_000, 12]],
      LEFT_RIGHT,
    ]);
    const routineId = nextId();
    const workoutId = nextId();
    await store.transaction((tx) =>
      saveFriendWorkoutAsRoutine(tx, sam, db, {
        ownerId: SAM,
        sourceWorkoutId: source.workoutId,
        routineId,
        nextId,
      }),
    );
    const routine = await store.transaction((tx) => tx.getRoutine(routineId));
    expect(routine?.rightSides).toEqual([
      {
        exerciseId: CURL,
        setNumber: 2,
        weightG: 20_000,
        reps: 8,
        rightWeightG: 17_500,
        rightReps: 6,
      },
    ]);
    await store.transaction((tx) =>
      startWorkoutFromRoutine(tx, sam, db, {
        ownerId: SAM,
        routineId,
        workoutId,
        startedAt: at(19, 0),
        nextId,
      }),
    );
    const sets = await setsOf(store, workoutId);
    expect(sets[0]).toMatchObject({ side: null, weightG: 15_000 });
    expect(sets[1]).toMatchObject(planned([20_000, 8], [17_500, 6]));
  });

  it("splits a routine without right sides when the last set was split", async () => {
    const { db, store } = await openSqlite();
    const wasSplit = () =>
      readLastSetWasSplit(db, { ownerId: SAM, exerciseId: CURL });
    expect(await wasSplit()).toBe(false);
    await log(store, sam, 17, CURL, [[[15_000, 12]], LEFT_RIGHT]);
    // A friend's sets don't count.
    await log(store, ria, 18, CURL, [[[15_000, 12]]]);
    expect(await wasSplit()).toBe(true);

    const routineId = nextId();
    const workoutId = nextId();
    const set = {
      type: "normal" as const,
      weightG: 22_500,
      reps: 5,
      durationS: null,
      distanceM: null,
    };
    await store.transaction((tx) =>
      createRoutine(tx, sam, db, {
        ownerId: SAM,
        routineId,
        name: "Arms",
        exercises: [
          {
            exerciseId: CURL,
            supersetGroup: null,
            restSeconds: null,
            notes: null,
            sets: [set, { ...set, type: "drop" as const }],
          },
          {
            exerciseId: LUNGE,
            supersetGroup: null,
            restSeconds: null,
            notes: null,
            sets: [set],
          },
        ],
      }),
    );
    await store.transaction((tx) =>
      startWorkoutFromRoutine(tx, sam, db, {
        ownerId: SAM,
        routineId,
        workoutId,
        startedAt: at(19, 0),
        nextId,
      }),
    );
    const sets = await setsOf(store, workoutId);
    const byEntry = await store.transaction((tx) =>
      tx.listEntriesByWorkout(workoutId),
    );
    const curl = byEntry.find((e) => e.exerciseId === CURL);
    const curls = sets.filter((s) => s.entryId === curl?.id);
    expect(curls[0]).toMatchObject(planned([22_500, 5], [22_500, 5]));
    expect(curls[1]).toMatchObject({ type: "drop", side: null });
    expect(sets.find((s) => s.entryId !== curl?.id)?.side).toBeNull();
    // The planned sets aren't logged, so they don't change the answer.
    expect(await wasSplit()).toBe(true);
    await log(store, sam, 20, CURL, [[[15_000, 12]]]);
    expect(await wasSplit()).toBe(false);
  });

  it("starts a timed exercise even when its last set was split", async () => {
    const { db, store } = await openSqlite();
    const exerciseId = libraryExerciseId("Plank");
    await log(store, sam, 17, exerciseId, [LEFT_RIGHT]);
    expect(await readLastSetWasSplit(db, { ownerId: SAM, exerciseId })).toBe(
      true,
    );
    const routineId = nextId();
    const workoutId = nextId();
    await store.transaction(async (tx) => {
      await createRoutine(tx, sam, db, {
        ownerId: SAM,
        routineId,
        name: "Core",
        exercises: [
          {
            exerciseId,
            supersetGroup: null,
            restSeconds: null,
            notes: null,
            sets: [
              {
                type: "normal",
                weightG: 20_000,
                reps: 8,
                durationS: 30,
                distanceM: null,
              },
            ],
          },
        ],
      });
      await startWorkoutFromRoutine(tx, sam, db, {
        ownerId: SAM,
        routineId,
        workoutId,
        startedAt: at(19, 0),
        nextId,
      });
    });
    expect(await setsOf(store, workoutId)).toMatchObject([PLANNED]);
  });

  it("goes by the set logged last, not the one lowest in the list", async () => {
    const { db, store } = await openSqlite();
    const wasSplit = () =>
      readLastSetWasSplit(db, { ownerId: SAM, exerciseId: CURL });
    const even = (minute: number) => ({
      ...PLANNED,
      completedAt: at(17, minute),
    });
    const split = (minute: number, other: number) => ({
      ...even(minute),
      side: "left" as const,
      otherWeightG: 20_000,
      otherReps: 8,
      otherCompletedAt: at(17, other),
    });
    const { setIds } = await log(store, sam, 17, CURL, [even(9), split(1, 2)]);
    expect(await wasSplit()).toBe(false);
    // The second side counts, even when the first is older than the even set.
    await store.transaction((tx) =>
      sam.patchSet(tx, setIds[1] as Uuid, { otherCompletedAt: at(17, 10) }),
    );
    expect(await wasSplit()).toBe(true);
  });

  it("leaves an exercise even where the routine splits it elsewhere", async () => {
    const { db, store } = await openSqlite();
    await log(store, sam, 17, CURL, [LEFT_RIGHT]);
    const [routineId, workoutId] = [nextId(), nextId()];
    const curls = (weightG: number) => ({
      exerciseId: CURL,
      supersetGroup: null,
      restSeconds: null,
      notes: null,
      sets: [
        {
          type: "normal" as const,
          weightG,
          reps: 8,
          durationS: null,
          distanceM: null,
        },
      ],
    });
    await store.transaction(async (tx) => {
      await sam.createRoutine(tx, routineId, {
        name: "Arms",
        position: 0,
        exercises: [curls(20_000), curls(15_000)],
        rightSides: [
          {
            exerciseId: CURL,
            setNumber: 1,
            weightG: 20_000,
            reps: 8,
            rightWeightG: 17_500,
            rightReps: 8,
          },
        ],
      });
      await startWorkoutFromRoutine(tx, sam, db, {
        ownerId: SAM,
        routineId,
        workoutId,
        startedAt: at(19, 0),
        nextId,
      });
    });
    const sides = (await setsOf(store, workoutId)).map((s) => [
      s.weightG,
      s.side,
    ]);
    expect(sides).toHaveLength(2);
    expect(sides).toEqual(
      expect.arrayContaining([
        [20_000, "left"],
        [15_000, null],
      ]),
    );
  });
});

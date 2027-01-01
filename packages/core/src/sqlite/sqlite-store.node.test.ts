import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import {
  createLocalWriter,
  createNodeSqliteDriver,
  EVEN_SET,
  migrateSqliteSchema,
  readExerciseNote,
  SQLITE_MIGRATIONS,
  SQLITE_SCHEMA_VERSION,
  SqliteSyncStore,
  type StoredProfile,
  type StoredWorkout,
  type StoredWorkoutSet,
  selectFriendActivity,
  type Uuid,
} from "../index.ts";
import {
  defineEngineSuite,
  type EngineSuiteHarness,
  type EngineSuiteStore,
} from "../sync/engine.suite.ts";
import { defineExerciseNotesSuite } from "../sync/exercise-notes.suite.ts";
import { defineExerciseSettingsSuite } from "../sync/exercise-settings.suite.ts";
import { defineInboxMarksSuite } from "../sync/inbox-marks.suite.ts";
import { definePrivateDefaultSuite } from "../sync/private-default.suite.ts";
import { defineSplitSetsSuite } from "../sync/split-sets.suite.ts";
import { defineWeekdaysSuite } from "../sync/weekdays.suite.ts";
import { inspectSqliteStore } from "./testing.ts";

const dir = mkdtempSync(join(tmpdir(), "lite-core-sqlite-"));
afterAll(() => {
  for (const { db, store } of connections.values()) {
    store.stopCheckpoints();
    if (db.isOpen) db.close();
  }
  rmSync(dir, { recursive: true, force: true });
});
let fileCounter = 0;
const nextPath = () => join(dir, `store-${++fileCounter}.db`);

const connections = new Map<
  EngineSuiteStore,
  { db: DatabaseSync; store: SqliteSyncStore }
>();

async function openAt(path: string) {
  const db = new DatabaseSync(path);
  const store = await SqliteSyncStore.open(createNodeSqliteDriver(db));
  const inspected = inspectSqliteStore(store, db);
  connections.set(inspected, { db, store });
  return { db, store, inspected };
}

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const BENCH: Uuid = "0193c8a1-0000-7000-8000-000000000099";

describe("SqliteSyncStore runs every SyncEngine scenario", () => {
  const harness: EngineSuiteHarness = {
    create: async () => (await openAt(nextPath())).inspected,
    restart: async (store) => {
      const entry = connections.get(store);
      if (!entry) throw new Error("unknown store");
      // Copy the committed database to a new file and open it with a new
      // connection. The original store stays usable, like a Memory snapshot.
      const copy = nextPath();
      entry.db.exec(`VACUUM INTO '${copy}'`);
      return (await openAt(copy)).inspected;
    },
  };
  defineEngineSuite(harness);
  defineWeekdaysSuite(harness);
  definePrivateDefaultSuite(harness);
  defineExerciseNotesSuite(harness);
  defineExerciseSettingsSuite(harness);
  defineInboxMarksSuite(harness);
  defineSplitSetsSuite(harness);
});

describe("SqliteSyncStore on disk", () => {
  it("keeps outbox, cursor, flags and sync_error rows across close and reopen", async () => {
    const path = nextPath();
    const first = await openAt(path);
    const writer = createLocalWriter({ ownerId: SAM });
    const workoutId: Uuid = "0193c8a1-0000-7000-8000-0000000000a1";
    const entryId: Uuid = "0193c8a1-0000-7000-8000-0000000000a2";
    const setId: Uuid = "0193c8a1-0000-7000-8000-0000000000a3";

    await first.store.transaction(async (tx) => {
      await writer.createWorkout(tx, workoutId, {
        title: "Push",
        startedAt: "2026-12-15T09:00:00.000Z",
      });
      await writer.createEntry(tx, entryId, {
        workoutId,
        exerciseId: BENCH,
        position: 0,
      });
      await writer.createSet(tx, setId, {
        workoutId,
        entryId,
        position: 0,
        weightG: 100_000,
        reps: 5,
        completedAt: "2026-12-15T09:05:00.000Z",
        prKinds: ["weight"],
      });
      await tx.markRowSyncError("set", setId, true);
      await tx.addSyncError({
        id: "0193c8a1-0000-7000-8000-0000000000a4",
        opId: "0193c8a1-0000-7000-8000-0000000000a5",
        entity: "set",
        rowId: setId,
        code: "invalid",
        message: "reps out of range",
        createdAt: 1,
      });
      await tx.setMetadata({
        cursor: "cursor-7",
        lastProtocolVersion: 1,
        firstSyncDone: true,
        pendingPrRecompute: true,
        serverClockOffsetMs: -1234,
        owners: [
          { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
          {
            userId: RIA,
            self: false,
            displayName: "Ria",
            friendsSince: "2026-12-01T00:00:00.000Z",
          },
        ],
        hevyDeletedSkippedIds: [workoutId],
      });
    });
    const before = {
      meta: first.inspected.getMetadata(),
      outbox: first.inspected.getOutbox(),
      errors: first.inspected.getSyncErrors(),
      sets: first.inspected.listSets(workoutId),
    };
    first.db.close();

    const second = await openAt(path);
    expect(second.inspected.getMetadata()).toEqual(before.meta);
    expect(second.inspected.getOutbox()).toEqual(before.outbox);
    expect(second.inspected.getOutbox().map((o) => o.seq)).toEqual([1, 2, 3]);
    expect(second.inspected.getSyncErrors()).toEqual(before.errors);
    expect(second.inspected.listSets(workoutId)).toEqual(before.sets);
    expect(second.inspected.listSets(workoutId)[0]?.syncError).toBe(true);

    // seq keeps growing after a restart, even once the outbox drains.
    await second.store.transaction(async (tx) => {
      await tx.deleteOutboxByOpIds(before.outbox.map((o) => o.opId));
      await writer.patchSet(tx, setId, { reps: 6 });
    });
    expect(second.inspected.getOutbox().map((o) => o.seq)).toEqual([4]);
    second.db.close();
  });

  it("rolls back every write in a failed transaction", async () => {
    const { store, inspected, db } = await openAt(nextPath());
    const writer = createLocalWriter({ ownerId: SAM });
    await expect(
      store.transaction(async (tx) => {
        await writer.createWorkout(tx, "0193c8a1-0000-7000-8000-0000000000b1", {
          title: "Gone",
          startedAt: "2026-12-15T09:00:00.000Z",
        });
        await tx.setMetadata({ cursor: "never" });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(inspected.getOutbox()).toEqual([]);
    expect(inspected.listWorkouts()).toEqual([]);
    expect(inspected.getMetadata().cursor).toBeNull();
    db.close();
  });

  it("rejects a transaction handle used after commit", async () => {
    const { store, db } = await openAt(nextPath());
    let leaked: Parameters<Parameters<typeof store.transaction>[0]>[0] | null =
      null;
    await store.transaction(async (tx) => {
      leaked = tx;
    });
    await expect(
      (leaked as unknown as { getMetadata(): Promise<unknown> }).getMetadata(),
    ).rejects.toThrow("after its transaction finished");
    db.close();
  });

  it("migrates once, sets WAL, and refuses a newer schema", async () => {
    const path = nextPath();
    const { db } = await openAt(path);
    const version = db.prepare("PRAGMA user_version").get() as {
      user_version: number;
    };
    expect(version.user_version).toBe(SQLITE_SCHEMA_VERSION);
    const mode = db.prepare("PRAGMA journal_mode").get() as {
      journal_mode: string;
    };
    expect(mode.journal_mode).toBe("wal");
    const again = await migrateSqliteSchema(createNodeSqliteDriver(db));
    expect(again).toEqual({
      fromVersion: SQLITE_SCHEMA_VERSION,
      toVersion: SQLITE_SCHEMA_VERSION,
    });
    db.exec(`PRAGMA user_version = ${SQLITE_SCHEMA_VERSION + 1}`);
    await expect(
      migrateSqliteSchema(createNodeSqliteDriver(db)),
    ).rejects.toThrow("newer than this build");
    db.close();
  });

  it("keeps routines and queued ops from schema 6, unscheduled and free to send", async () => {
    const path = nextPath();
    const old = new DatabaseSync(path);
    await migrateSqliteSchema(
      createNodeSqliteDriver(old),
      SQLITE_MIGRATIONS.slice(0, 6),
    );
    const id = "0193c8a1-0000-7000-8000-0000000000d1";
    old
      .prepare(
        "INSERT INTO routines (id, owner_id, name, position, exercises_json) VALUES (?, ?, 'Push', 0, '[]')",
      )
      .run(id, SAM);
    old
      .prepare(
        `INSERT INTO outbox (op_id, entity, row_id, kind, fields_json, created_at) VALUES (?, 'routine', ?, 'upsert', '{"name":"Push"}', 1)`,
      )
      .run("0193c8a1-0000-7000-8000-0000000000d2", id);
    old.close();

    const { db, inspected } = await openAt(path);
    expect(inspected.listRoutines()).toMatchObject([
      { id, name: "Push", weekdays: [] },
    ]);
    const [op] = inspected.getOutbox();
    expect(op).toMatchObject({ rowId: id, fields: { name: "Push" } });
    expect(op?.minProtocol).toBeUndefined();
    db.close();
  });

  it("keeps the profile from schema 7, with new workouts for friends", async () => {
    const path = nextPath();
    const old = new DatabaseSync(path);
    await migrateSqliteSchema(
      createNodeSqliteDriver(old),
      SQLITE_MIGRATIONS.slice(0, 7),
    );
    old
      .prepare(
        "INSERT INTO profiles (id, display_name, weight_unit) VALUES (?, 'Sam', 'lb')",
      )
      .run(SAM);
    old.close();

    const { db, store } = await openAt(path);
    const read = () => store.transaction((tx) => tx.getProfile(SAM));
    const before = await read();
    expect(before).toMatchObject({
      displayName: "Sam",
      weightUnit: "lb",
      privateByDefault: false,
    });
    for (const privateByDefault of [true, false]) {
      await store.transaction((tx) =>
        tx.upsertProfile({ ...(before as StoredProfile), privateByDefault }),
      );
      expect((await read())?.privateByDefault).toBe(privateByDefault);
    }
    db.close();
  });

  it("adds exercise notes to schema 8 and keeps the profile and queued ops", async () => {
    const path = nextPath();
    const old = new DatabaseSync(path);
    await migrateSqliteSchema(
      createNodeSqliteDriver(old),
      SQLITE_MIGRATIONS.slice(0, 8),
    );
    old
      .prepare(
        "INSERT INTO profiles (id, display_name, weight_unit, private_by_default) VALUES (?, 'Sam', 'lb', 1)",
      )
      .run(SAM);
    old
      .prepare(
        `INSERT INTO outbox (op_id, entity, row_id, kind, fields_json, created_at) VALUES (?, 'profile', ?, 'upsert', '{"weightUnit":"lb"}', 1)`,
      )
      .run("0193c8a1-0000-7000-8000-0000000000e1", SAM);
    old.close();

    const { db, store, inspected } = await openAt(path);
    expect(await store.transaction((tx) => tx.getProfile(SAM))).toMatchObject({
      weightUnit: "lb",
      privateByDefault: true,
    });
    expect(inspected.getOutbox()).toHaveLength(1);

    const driver = createNodeSqliteDriver(db);
    expect(await readExerciseNote(driver, SAM, BENCH)).toBeNull();
    const writer = createLocalWriter({ ownerId: SAM });
    await store.transaction((tx) =>
      writer.setExerciseNote(tx, BENCH, "Seat 4"),
    );
    expect(await readExerciseNote(driver, SAM, BENCH)).toBe("Seat 4");
    expect(await readExerciseNote(driver, RIA, BENCH)).toBeNull();
    await store.transaction((tx) => writer.setExerciseNote(tx, BENCH, null));
    expect(await readExerciseNote(driver, SAM, BENCH)).toBeNull();
    db.close();
  });

  it("reads sets and routines from schema 9 as even", async () => {
    const path = nextPath();
    const old = new DatabaseSync(path);
    await migrateSqliteSchema(
      createNodeSqliteDriver(old),
      SQLITE_MIGRATIONS.slice(0, 9),
    );
    const id = "0193c8a1-0000-7000-8000-0000000000e1";
    old
      .prepare(
        "INSERT INTO sets (id, owner_id, workout_id, entry_id, position, type, weight_g, reps) VALUES (?, ?, ?, ?, 0, 'normal', 20000, 8)",
      )
      .run(id, SAM, id, id);
    old
      .prepare(
        "INSERT INTO routines (id, owner_id, name, position, exercises_json) VALUES (?, ?, 'Pull', 0, '[]')",
      )
      .run(id, SAM);
    old.close();

    const { db, store } = await openAt(path);
    const [set, routine] = await store.transaction(async (tx) => [
      await tx.getSet(id),
      await tx.getRoutine(id),
    ]);
    expect(set).toMatchObject({ weightG: 20_000, reps: 8, ...EVEN_SET });
    expect(routine).toMatchObject({ name: "Pull", rightSides: [] });
    db.close();
  });

  it("keeps how far schema 12 had read, and its friends", async () => {
    const path = nextPath();
    const old = new DatabaseSync(path);
    await migrateSqliteSchema(
      createNodeSqliteDriver(old),
      SQLITE_MIGRATIONS.slice(0, 12),
    );
    old.exec("INSERT OR IGNORE INTO sync_meta (id) VALUES (1)");
    old.exec("UPDATE sync_meta SET cursor = 'c', activity_seen_ms = 5");
    old
      .prepare(
        "INSERT INTO owners (user_id, self, display_name, position) VALUES (?, 0, 'Sam', 0)",
      )
      .run(SAM);
    old.close();

    const { db, store, inspected } = await openAt(path);
    const meta = inspected.getMetadata();
    expect(meta).toMatchObject({
      cursor: "c",
      activitySeenMs: 5,
      // It may have stopped halfway, so nothing counts as read until a pull ends.
      pullUnfinished: true,
      owners: [{ userId: SAM, displayName: "Sam" }],
    });
    // Nobody has said who invited whom yet.
    expect(meta.owners[0]).not.toHaveProperty("invited");
    expect(await store.transaction((tx) => tx.listInboxMarks())).toEqual([]);
    db.close();
  });

  it("prunes every row of a removed friend and keeps everyone else's", async () => {
    const { store, inspected, db } = await openAt(nextPath());
    const workout = (id: Uuid, ownerId: Uuid) => ({
      id,
      ownerId,
      updatedAt: "2026-12-15T09:00:00.000Z",
      title: "W",
      notes: null,
      startedAt: "2026-12-15T09:00:00.000Z",
      finishedAt: null,
      routineId: null,
      source: "app",
      private: false,
      syncError: false,
    });
    await store.transaction(async (tx) => {
      await tx.upsertProfile({
        id: RIA,
        displayName: "Ria",
        weightUnit: "kg",
        privateByDefault: true,
        updatedAt: null,
        syncError: false,
      });
      await tx.upsertWorkout(
        workout("0193c8a1-0000-7000-8000-0000000000c1", RIA),
      );
      await tx.upsertWorkout(
        workout("0193c8a1-0000-7000-8000-0000000000c2", SAM),
      );
      await tx.upsertReaction({
        id: "0193c8a1-0000-7000-8000-0000000000c3",
        ownerId: SAM,
        targetOwnerId: RIA,
        updatedAt: null,
        workoutId: "0193c8a1-0000-7000-8000-0000000000c1",
        setId: "0193c8a1-0000-7000-8000-0000000000c4",
        emoji: "👏",
        removed: false,
        syncError: false,
      });
    });
    await store.transaction((tx) => tx.deleteRowsNotOwnedBy(new Set([SAM])));
    expect(inspected.listWorkouts().map((w) => w.ownerId)).toEqual([SAM]);
    expect(inspected.listReactions()).toEqual([]);
    expect(db.prepare("SELECT count(*) AS n FROM profiles").get()).toEqual({
      n: 0,
    });
    db.close();
  });

  it("builds the friends screen: live status, last workout, PR reactions, week strip", async () => {
    const { store, db } = await openAt(nextPath());
    const KAI: Uuid = "0193c8a1-0000-7000-8000-000000000003";
    const ZED: Uuid = "0193c8a1-0000-7000-8000-000000000004";
    const nowMs = Date.parse("2026-12-15T12:00:00.000Z");
    const hours = (h: number) => new Date(nowMs - h * 3_600_000).toISOString();
    const workout = (
      id: Uuid,
      ownerId: Uuid,
      startedAt: string,
      finishedAt: string | null,
      updatedAt: string,
    ): StoredWorkout => ({
      id,
      ownerId,
      updatedAt,
      title: "W",
      notes: null,
      startedAt,
      finishedAt,
      routineId: null,
      source: "app",
      private: false,
      syncError: false,
    });
    const set = (
      id: Uuid,
      workoutId: Uuid,
      entryId: Uuid,
      ownerId: Uuid,
      position: number,
      completedAt: string | null,
      prKinds: string[] = [],
    ): StoredWorkoutSet => ({
      id,
      ownerId,
      workoutId,
      entryId,
      position,
      type: "normal",
      weightG: 100_000,
      reps: 5,
      durationS: null,
      distanceM: null,
      rpe: null,
      completedAt,
      ...EVEN_SET,
      prKinds,
      syncError: false,
    });
    const u = (n: number): Uuid =>
      `0193c8a1-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;

    await store.transaction(async (tx) => {
      // Server clock runs 30 min behind the device.
      await tx.setMetadata({
        serverClockOffsetMs: -30 * 60_000,
        owners: [
          { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
          { userId: RIA, self: false, displayName: "Ria", friendsSince: null },
          { userId: KAI, self: false, displayName: "Kai", friendsSince: null },
          { userId: ZED, self: false, displayName: "Zed", friendsSince: null },
        ],
      });
      // Ria: finished 24 h ago (PR set with one live and one removed
      // reaction), now training. Updated 3h10m ago by the device clock, which
      // is 2h40m ago by the server clock, so still inside the 3 h window.
      await tx.upsertWorkout(
        workout(u(0x100), RIA, hours(25), hours(24), hours(24)),
      );
      await tx.upsertEntry({
        id: u(0x101),
        ownerId: RIA,
        workoutId: u(0x100),
        exerciseId: BENCH,
        position: 0,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sides: null,
        syncError: false,
      });
      await tx.upsertSet(
        set(u(0x102), u(0x100), u(0x101), RIA, 0, hours(24.5), ["weight"]),
      );
      await tx.upsertSet(
        set(u(0x103), u(0x100), u(0x101), RIA, 1, hours(24.4)),
      );
      await tx.upsertReaction({
        id: u(0x104),
        ownerId: SAM,
        targetOwnerId: RIA,
        updatedAt: hours(20),
        workoutId: u(0x100),
        setId: u(0x102),
        emoji: "👏",
        removed: false,
        syncError: false,
      });
      await tx.upsertReaction({
        id: u(0x105),
        ownerId: KAI,
        targetOwnerId: RIA,
        updatedAt: hours(19),
        workoutId: u(0x100),
        setId: u(0x102),
        emoji: "👏",
        removed: true,
        syncError: false,
      });
      await tx.upsertWorkout(
        workout(u(0x110), RIA, hours(3.5), null, hours(3 + 1 / 6)),
      );
      await tx.upsertEntry({
        id: u(0x111),
        ownerId: RIA,
        workoutId: u(0x110),
        exerciseId: u(0x999),
        position: 0,
        supersetGroup: null,
        restSeconds: null,
        notes: null,
        sides: null,
        syncError: false,
      });
      await tx.upsertSet(set(u(0x112), u(0x110), u(0x111), RIA, 0, hours(3.3)));
      await tx.upsertSet(set(u(0x113), u(0x110), u(0x111), RIA, 1, null));
      // Kai: an in-progress workout gone stale (5 h), plus one finished 3 days ago.
      await tx.upsertWorkout(workout(u(0x200), KAI, hours(6), null, hours(5)));
      await tx.upsertWorkout(
        workout(u(0x210), KAI, hours(72), hours(71), hours(71)),
      );
    });

    const day = 24 * 3_600_000;
    const dayBoundariesMs = Array.from(
      { length: 8 },
      (_, i) => nowMs - (7 - i) * day,
    );
    const overview = await store.getFriendsOverview({ nowMs, dayBoundariesMs });
    expect(overview.serverClockOffsetMs).toBe(-30 * 60_000);
    expect(overview.friends.map((f) => f.owner.displayName)).toEqual([
      "Ria",
      "Kai",
      "Zed",
    ]);

    const [ria, kai, zed] = overview.friends;
    expect(ria?.activity).toMatchObject({
      kind: "training_now",
      completedSetCount: 1,
      currentExerciseId: u(0x999),
    });
    expect(ria?.lastWorkout?.workout.id).toBe(u(0x100));
    expect(ria?.lastWorkout?.durationMs).toBe(3_600_000);
    expect(ria?.lastWorkout?.completedSetCount).toBe(2);
    expect(ria?.lastWorkout?.exerciseIds).toEqual([BENCH]);
    expect(ria?.lastWorkout?.exercises).toEqual([
      {
        entryId: u(0x101),
        exerciseId: BENCH,
        sides: null,
        effectiveSides: 1,
        completedSetCount: 2,
      },
    ]);
    expect(ria?.lastWorkout?.prSets).toHaveLength(1);
    expect(ria?.lastWorkout?.prSets[0]?.exerciseId).toBe(BENCH);
    expect(
      ria?.lastWorkout?.prSets[0]?.reactions.map((r) => r.ownerId),
    ).toEqual([SAM]);
    // Day 6 covers the last 24 h, day 5 the 24 h before.
    expect(ria?.trainedDays).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
      true,
    ]);

    expect(kai?.activity).toMatchObject({ kind: "last_workout" });
    expect(
      kai?.activity.kind === "last_workout" && kai.activity.workout.id,
    ).toBe(u(0x210));
    expect(kai?.trainedDays).toEqual([
      false,
      false,
      false,
      false,
      true,
      false,
      true,
    ]);

    expect(zed).toEqual({
      owner: {
        userId: ZED,
        self: false,
        displayName: "Zed",
        friendsSince: null,
      },
      activity: { kind: "none" },
      liveWorkoutTitle: null,
      livePrSets: [],
      liveReactions: [],
      lastWorkout: null,
      trainedDays: [false, false, false, false, false, false, false],
    });
    db.close();
  });

  it("queues read() behind a running transaction and rolls back a failed read", async () => {
    const { store, db } = await openAt(nextPath());
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const write = store.transaction(async (tx) => {
      await tx.setMetadata({ cursor: "half" });
      await gate;
      await tx.setMetadata({ cursor: "done" });
    });
    const read = store.read((q) => q.get("SELECT cursor FROM sync_meta"));
    release();
    await write;
    expect(await read).toEqual({ cursor: "done" });

    await expect(
      store.read(async (q) => {
        await q.run("UPDATE sync_meta SET cursor = 'leaked'");
        throw new Error("read failed");
      }),
    ).rejects.toThrow("read failed");
    expect(
      await store.read((q) => q.get("SELECT cursor FROM sync_meta")),
    ).toEqual({
      cursor: "done",
    });
    db.close();
  });

  it("rejects a migration list with gaps before running any of it", async () => {
    const db = new DatabaseSync(nextPath());
    const driver = createNodeSqliteDriver(db);
    await expect(
      migrateSqliteSchema(driver, [
        { version: 1, sql: "CREATE TABLE a (x)" },
        { version: 3, sql: "CREATE TABLE b (x)" },
      ]),
    ).rejects.toThrow("without gaps");
    expect(db.prepare("PRAGMA user_version").get()).toEqual({
      user_version: 0,
    });
    expect(
      db
        .prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'a'")
        .get(),
    ).toEqual({ n: 0 });
    db.close();
  });

  it("orders friends-screen PR sets by exercise and reactions by time, pending last", async () => {
    const { store, db } = await openAt(nextPath());
    const nowMs = Date.parse("2026-12-15T12:00:00.000Z");
    const u = (n: number): Uuid =>
      `0193c8a1-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
    const KAI: Uuid = u(0x3);
    const w = u(0x100);
    const live = (id: Uuid, startedAt: string): StoredWorkout => ({
      id,
      ownerId: RIA,
      updatedAt: "2026-12-15T11:50:00.000Z",
      title: id,
      notes: null,
      startedAt,
      finishedAt: null,
      routineId: null,
      source: "app",
      private: false,
      syncError: false,
    });
    const pr = (
      id: Uuid,
      entryId: Uuid,
      position: number,
    ): StoredWorkoutSet => ({
      id,
      ownerId: RIA,
      workoutId: w,
      entryId,
      position,
      type: "normal",
      weightG: 1,
      reps: 1,
      durationS: null,
      distanceM: null,
      rpe: null,
      completedAt: "2026-12-14T10:10:00.000Z",
      ...EVEN_SET,
      prKinds: ["weight"],
      syncError: false,
    });
    const reaction = (id: Uuid, ownerId: Uuid, updatedAt: string | null) => ({
      id,
      ownerId,
      targetOwnerId: RIA,
      updatedAt,
      workoutId: w,
      setId: u(0x110),
      emoji: "👏",
      removed: false,
      syncError: false,
    });
    await store.transaction(async (tx) => {
      await tx.setMetadata({
        owners: [
          { userId: SAM, self: true, displayName: "Sam", friendsSince: null },
          { userId: RIA, self: false, displayName: "Ria", friendsSince: null },
        ],
      });
      await tx.upsertWorkout({
        ...live(w, "2026-12-14T10:00:00.000Z"),
        finishedAt: "2026-12-14T11:00:00.000Z",
      });
      for (const [entry, position] of [
        [u(0x101), 0],
        [u(0x102), 1],
      ] as const) {
        await tx.upsertEntry({
          id: entry,
          ownerId: RIA,
          workoutId: w,
          exerciseId: entry,
          position,
          supersetGroup: null,
          restSeconds: null,
          notes: null,
          sides: null,
          syncError: false,
        });
      }
      // Entry 0 has PRs at positions 0 and 1, entry 1 at position 0.
      await tx.upsertSet(pr(u(0x112), u(0x102), 0));
      await tx.upsertSet(pr(u(0x111), u(0x101), 1));
      await tx.upsertSet(pr(u(0x110), u(0x101), 0));
      // Sam's reaction is still pending; Kai's two timestamps differ only in
      // fraction digits, which sort backwards as text.
      await tx.upsertReaction(reaction(u(0x120), SAM, null));
      await tx.upsertReaction(
        reaction(u(0x121), KAI, "2026-12-14T12:00:00.500Z"),
      );
      await tx.upsertReaction(
        reaction(u(0x122), u(0x4), "2026-12-14T12:00:00Z"),
      );
      // Two live workouts: the later start wins.
      await tx.upsertWorkout(live(u(0x200), "2026-12-15T11:00:00.000Z"));
      await tx.upsertWorkout(live(u(0x201), "2026-12-15T11:30:00.000Z"));
    });

    const [ria] = (await store.getFriendsOverview({ nowMs })).friends;
    expect(ria?.lastWorkout?.prSets.map((p) => p.set.id)).toEqual([
      u(0x110),
      u(0x111),
      u(0x112),
    ]);
    expect(ria?.lastWorkout?.prSets[0]?.reactions.map((r) => r.id)).toEqual([
      u(0x122),
      u(0x121),
      u(0x120),
    ]);
    expect(
      ria?.activity.kind === "training_now" && ria.activity.workout.id,
    ).toBe(u(0x201));
    db.close();
  });

  it("breaks start-time ties the same way selectFriendActivity does", async () => {
    const { store, db } = await openAt(nextPath());
    const nowMs = Date.parse("2026-12-15T12:00:00.000Z");
    const u = (n: number): Uuid =>
      `0193c8a1-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
    const w = (
      id: Uuid,
      startedAt: string,
      finishedAt: string | null,
    ): StoredWorkout => ({
      id,
      ownerId: RIA,
      updatedAt: "2026-12-15T11:50:00.000Z",
      title: id,
      notes: null,
      startedAt,
      finishedAt,
      routineId: null,
      source: "app",
      private: false,
      syncError: false,
    });
    // Same instant, different strings: the helper ranks by string first.
    const workouts = [
      w(u(0x2), "2026-12-15T10:00:00Z", null),
      w(u(0x9), "2026-12-15T10:00:00.000Z", null),
      w(u(0x12), "2026-12-14T10:00:00Z", "2026-12-14T11:00:00Z"),
      w(u(0x19), "2026-12-14T10:00:00.000Z", "2026-12-14T11:00:00Z"),
    ];
    await store.transaction(async (tx) => {
      await tx.setMetadata({
        owners: [
          { userId: RIA, self: false, displayName: "Ria", friendsSince: null },
        ],
      });
      for (const workout of workouts) await tx.upsertWorkout(workout);
    });
    const details = (list: StoredWorkout[]) =>
      list.map((workout) => ({ workout, entries: [], sets: [] }));
    const expectedLive = selectFriendActivity(details(workouts), nowMs, 0);
    const expectedLast = selectFriendActivity(
      details(workouts.filter((x) => x.finishedAt !== null)),
      nowMs,
      0,
    );

    const [ria] = (await store.getFriendsOverview({ nowMs })).friends;
    expect(ria?.activity.kind).toBe("training_now");
    expect(expectedLive.kind).toBe("training_now");
    expect(ria?.activity.kind !== "none" && ria?.activity.workout.id).toBe(
      expectedLive.kind !== "none" && expectedLive.workout.id,
    );
    expect(ria?.lastWorkout?.workout.id).toBe(
      expectedLast.kind !== "none" && expectedLast.workout.id,
    );
    db.close();
  });
});

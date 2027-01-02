import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  clearSyncErrors,
  createLocalWriter,
  createNodeSqliteDriver,
  DEFAULT_SYNC_ERRORS_LIMIT,
  dismissSyncError,
  readSyncCounts,
  readSyncDiagnostics,
  type SqlDatabase,
  SqliteSyncStore,
  type Uuid,
  WEEKDAYS_PROTOCOL_VERSION,
} from "../index.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const OTHER: Uuid = "0193c8a1-0000-7000-8000-000000000002";

describe("SQLite sync diagnostics", () => {
  it("returns empty defaults on a fresh database", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const store = await SqliteSyncStore.open(driver);

    const diag = await store.read((db) =>
      readSyncDiagnostics(db, { ownerId: SAM }),
    );
    expect(diag).toEqual({
      pendingOutboxCount: 0,
      heldOutboxCount: 0,
      firstSyncDone: false,
      hevyDeletedSkippedCount: 0,
      totalErrorCount: 0,
      errors: [],
      profile: null,
    });

    store.stopCheckpoints();
    raw.close();
  });

  it("counts the changes that wait for a newer server", async () => {
    const raw = new DatabaseSync(":memory:");
    const store = await SqliteSyncStore.open(createNodeSqliteDriver(raw));
    let seq = 0;
    const nextId = (): Uuid =>
      `0193c8a1-0000-7000-8000-${String(++seq).padStart(12, "0")}`;
    const writer = createLocalWriter({ ownerId: SAM, generateId: nextId });
    await store.transaction((tx) =>
      writer.createRoutine(tx, nextId(), {
        name: "Push",
        position: 0,
        exercises: [],
        weekdays: [1],
      }),
    );

    for (const [spoken, held] of [
      [WEEKDAYS_PROTOCOL_VERSION - 1, 1],
      [WEEKDAYS_PROTOCOL_VERSION, 0],
    ] as const) {
      await store.transaction((tx) =>
        tx.setMetadata({ lastProtocolVersion: spoken }),
      );
      const diag = await store.read((db) =>
        readSyncDiagnostics(db, { ownerId: SAM }),
      );
      expect(diag.pendingOutboxCount).toBe(2);
      expect(diag.heldOutboxCount).toBe(held);
      expect(await store.read(readSyncCounts)).toEqual({
        waiting: 2 - held,
        held,
        refused: 0,
      });
    }

    store.stopCheckpoints();
    raw.close();
  });

  it("reads outbox count, firstSyncDone, hevyDeletedSkippedCount, newest-first capped errors, and profile", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const store = await SqliteSyncStore.open(driver);
    let seq = 0;
    const nextId = (): Uuid =>
      `0193c8a1-0000-7000-8000-${String(++seq).padStart(12, "0")}`;
    const writer = createLocalWriter({ ownerId: SAM, generateId: nextId });

    await store.transaction(async (tx) => {
      await tx.setMetadata({
        firstSyncDone: true,
        hevyDeletedSkippedIds: [nextId(), nextId(), nextId()],
      });
      await tx.upsertProfile({
        id: SAM,
        displayName: "Sam",
        weightUnit: "kg",
        privateByDefault: true,
        updatedAt: "2026-12-16T08:00:00.000Z",
        syncError: false,
      });
      await tx.upsertProfile({
        id: OTHER,
        displayName: "Ria",
        weightUnit: "lb",
        privateByDefault: false,
        updatedAt: "2026-12-16T08:00:00.000Z",
        syncError: true,
      });

      const w1 = nextId();
      await writer.createWorkout(tx, w1, {
        title: "Push",
        startedAt: "2026-12-16T09:00:00.000Z",
      });
      await writer.patchProfile(tx, { displayName: "Sam Lifts" });

      // Insert 55 errors to verify newest-first ordering (`ORDER BY rowid DESC`,
      // matching the reverse of `SqliteSyncStore.listSyncErrors()`) and default cap of 50.
      for (let i = 1; i <= 53; i += 1) {
        await tx.addSyncError({
          id: `0193c8a1-0000-7000-8000-${String(1000 + i).padStart(12, "0")}`,
          opId: nextId(),
          entity: "set",
          rowId: nextId(),
          code: "invalid",
          message: `error ${i}`,
          createdAt: 10_000 + i * 100,
        });
      }
      await tx.addSyncError({
        id: "0193c8a1-0000-7000-8000-000000009998",
        opId: nextId(),
        entity: "workout",
        rowId: nextId(),
        code: "conflict",
        message: "second newest",
        createdAt: 10_000 + 53 * 100,
      });
      await tx.addSyncError({
        id: "0193c8a1-0000-7000-8000-000000009999",
        opId: nextId(),
        entity: "profile",
        rowId: SAM,
        code: "too_large",
        message: "newest error",
        createdAt: 99_999,
      });
    });

    // Mixed-case ownerId still resolves the lowercase profile row via store.read().
    const diag = await store.read((db) =>
      readSyncDiagnostics(db, { ownerId: SAM.toUpperCase() }),
    );
    expect(diag.pendingOutboxCount).toBe(2);
    expect(diag.firstSyncDone).toBe(true);
    expect(diag.hevyDeletedSkippedCount).toBe(3);
    expect(diag.totalErrorCount).toBe(55);
    expect(diag.errors).toHaveLength(DEFAULT_SYNC_ERRORS_LIMIT);
    expect(diag.errors[0]?.id).toBe("0193c8a1-0000-7000-8000-000000009999");
    expect(diag.errors[1]?.id).toBe("0193c8a1-0000-7000-8000-000000009998");
    expect(diag.errors[2]?.message).toBe("error 53");
    expect(diag.profile).toEqual({
      displayName: "Sam Lifts",
      weightUnit: "kg",
      privateByDefault: true,
      updatedAt: "2026-12-16T08:00:00.000Z",
      syncError: false,
    });

    const limited = await readSyncDiagnostics(driver, {
      ownerId: SAM,
      errorLimit: 2,
    });
    expect(limited.totalErrorCount).toBe(55);
    expect(limited.errors).toHaveLength(2);

    const zero = await readSyncDiagnostics(driver, {
      ownerId: SAM,
      errorLimit: 0,
    });
    expect(zero.totalErrorCount).toBe(55);
    expect(zero.errors).toEqual([]);

    store.stopCheckpoints();
    raw.close();
  });

  it("dismissSyncError and clearSyncErrors remove diagnostic rows while preserving row syncError flags", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const store = await SqliteSyncStore.open(driver);
    let seq = 0;
    const nextId = (): Uuid =>
      `0193c8a1-0000-7000-8000-${String(++seq).padStart(12, "0")}`;
    const writer = createLocalWriter({ ownerId: SAM, generateId: nextId });

    const workoutId = nextId();
    const err1 = nextId();
    const err2 = nextId();

    await store.transaction(async (tx) => {
      await writer.createWorkout(tx, workoutId, {
        title: "Errored Workout",
        startedAt: "2026-12-16T09:00:00.000Z",
      });
      await tx.markRowSyncError("workout", workoutId, true);
      await tx.addSyncError({
        id: err1,
        opId: nextId(),
        entity: "workout",
        rowId: workoutId,
        code: "invalid",
        message: "first",
        createdAt: 1000,
      });
      await tx.addSyncError({
        id: err2,
        opId: nextId(),
        entity: "workout",
        rowId: workoutId,
        code: "invalid",
        message: "second",
        createdAt: 2000,
      });
    });

    const dismissed = await store.transaction(async () =>
      dismissSyncError(driver, { errorId: err1 }),
    );
    expect(dismissed).toBe(true);
    expect(
      await store.transaction(async () =>
        dismissSyncError(driver, { errorId: err1 }),
      ),
    ).toBe(false);

    const afterOne = await store.read((db) =>
      readSyncDiagnostics(db, { ownerId: SAM }),
    );
    expect(afterOne.totalErrorCount).toBe(1);
    expect(afterOne.errors.map((e) => e.id)).toEqual([err2]);

    const cleared = await store.transaction(async () =>
      clearSyncErrors(driver),
    );
    expect(cleared).toBe(1);

    const afterClear = await store.read((db) =>
      readSyncDiagnostics(db, { ownerId: SAM }),
    );
    expect(afterClear.totalErrorCount).toBe(0);
    expect(afterClear.errors).toEqual([]);

    // Crucially, the data row's syncError flag stays `true` per push-pull.md so
    // pull replacement / reset will not silently delete unsynced user data.
    await store.transaction(async (tx) => {
      expect((await tx.getWorkout(workoutId))?.syncError).toBe(true);
    });

    store.stopCheckpoints();
    raw.close();
  });

  it("uses primary key / covering indexes with zero unnecessary table scans in EXPLAIN QUERY PLAN", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const store = await SqliteSyncStore.open(driver);

    const statements: string[] = [];
    const recording: SqlDatabase = {
      ...driver,
      get: (sql, params) => {
        statements.push(sql);
        return driver.get(sql, params);
      },
      all: (sql, params) => {
        statements.push(sql);
        return driver.all(sql, params);
      },
    };

    await readSyncDiagnostics(recording, { ownerId: SAM });
    expect(statements).toHaveLength(6);

    const plansBySql = statements.map((sql) => {
      const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
      const plan = raw
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...placeholders) as Array<{ detail: string }>;
      return { sql, details: plan.map((p) => p.detail) };
    });

    // profiles lookup must use PK index, never SCAN profiles.
    const profilePlan = plansBySql.find((p) => p.sql.includes("FROM profiles"));
    expect(profilePlan?.details.some((d) => /^SEARCH profiles\b/.test(d))).toBe(
      true,
    );
    expect(profilePlan?.details.some((d) => /^SCAN profiles\b/.test(d))).toBe(
      false,
    );

    // sync_meta lookup must use INTEGER PRIMARY KEY, never SCAN sync_meta.
    const metaPlan = plansBySql.find((p) => p.sql.includes("FROM sync_meta"));
    expect(metaPlan?.details.some((d) => /^SEARCH sync_meta\b/.test(d))).toBe(
      true,
    );
    expect(metaPlan?.details.some((d) => /^SCAN sync_meta\b/.test(d))).toBe(
      false,
    );

    // outbox COUNT(*) must use a covering index rather than scanning table pages.
    const outboxPlan = plansBySql.find((p) => p.sql.includes("FROM outbox"));
    expect(outboxPlan?.details.some((d) => d.includes("COVERING INDEX"))).toBe(
      true,
    );

    // The held count reads only held ops.
    const heldPlan = plansBySql.find((p) => p.sql.includes("min_protocol > 1"));
    expect(
      heldPlan?.details.some((d) => d.includes("outbox_min_protocol")),
    ).toBe(true);

    // sync_errors COUNT(*) must also use its covering index.
    const errCountPlan = plansBySql.find((p) =>
      p.sql.includes("COUNT(*) AS count FROM sync_errors"),
    );
    expect(
      errCountPlan?.details.some((d) => d.includes("COVERING INDEX")),
    ).toBe(true);

    // sync_errors list must walk rowid DESC without a temp B-tree sort.
    const errListPlan = plansBySql.find((p) =>
      p.sql.includes("ORDER BY rowid DESC LIMIT"),
    );
    expect(errListPlan).toBeDefined();
    expect(errListPlan?.details.some((d) => d.includes("TEMP B-TREE"))).toBe(
      false,
    );

    store.stopCheckpoints();
    raw.close();
  });
});

import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  createLocalWriter,
  createNodeSqliteDriver,
  createSqlitePrDetector,
  detectPrKinds,
  migrateSqliteSchema,
  readExerciseWorkoutSetsFrom,
  readExerciseWorkoutsFrom,
  readPriorExercisePrBests,
  recomputeWorkoutExercisePrs,
  SQLITE_MIGRATIONS,
  SQLITE_SCHEMA_VERSION,
  type SqlDatabase,
  SqliteSyncStore,
  type Uuid,
} from "../index.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const RIA: Uuid = "0193c8a1-0000-7000-8000-000000000002";
const BENCH: Uuid = "0193c8a1-0000-7000-8000-0000000000b1";
const SQUAT: Uuid = "0193c8a1-0000-7000-8000-0000000000b2";

let seq = 0;
const nextId = (): Uuid =>
  `0193c8a1-0000-7000-8000-${String(++seq).padStart(12, "0")}`;

describe("SQLite PR history query & migration v3", () => {
  it("migrates an existing v2 database to v3 and creates exercise_entries_owner_exercise", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const v2 = await migrateSqliteSchema(driver, SQLITE_MIGRATIONS.slice(0, 2));
    expect(v2).toEqual({ fromVersion: 0, toVersion: 2 });

    const upgraded = await migrateSqliteSchema(driver);
    expect(upgraded).toEqual({
      fromVersion: 2,
      toVersion: SQLITE_SCHEMA_VERSION,
    });
    const idx = raw
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'exercise_entries_owner_exercise'",
      )
      .get() as { name: string } | undefined;
    expect(idx?.name).toBe("exercise_entries_owner_exercise");
    raw.close();
  });

  it("uses indexed lookups with no table scans in EXPLAIN QUERY PLAN", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    await SqliteSyncStore.open(driver);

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

    await readPriorExercisePrBests(recording, {
      ownerId: SAM,
      exerciseId: BENCH,
      beforeStartedAt: "2026-12-15T09:00:00.000Z",
      excludeWorkoutId: nextId(),
    });
    await readExerciseWorkoutsFrom(recording, {
      ownerId: SAM,
      exerciseId: BENCH,
      fromStartedAt: "2026-12-15T09:00:00.000Z",
      excludeWorkoutId: nextId(),
    });
    await readExerciseWorkoutSetsFrom(recording, {
      ownerId: SAM,
      exerciseId: BENCH,
      fromStartedAt: "2026-12-15T09:00:00.000Z",
      excludeWorkoutId: nextId(),
    });
    await readExerciseWorkoutSetsFrom(recording, {
      ownerId: SAM,
      exerciseId: BENCH,
      fromStartedAt: "not-a-timestamp",
      excludeWorkoutId: nextId(),
    });
    expect(statements).toHaveLength(4);

    const assertPlans = (phase: string) => {
      for (const [i, sql] of statements.entries()) {
        const placeholders = (sql.match(/\?/g) ?? []).map(() => "x");
        const plan = raw
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all(...placeholders) as Array<{ detail: string }>;
        const details = plan.map((p) => p.detail);

        for (const detail of details) {
          expect(
            /^SCAN\s+/.test(detail),
            `[${phase}] ${detail}\n  in ${sql}`,
          ).toBe(false);
        }
        const entryIdx = details.findIndex((d) =>
          d.includes("exercise_entries_owner_exercise"),
        );
        expect(
          entryIdx,
          `[${phase}] ${details.join(" | ")}`,
        ).toBeGreaterThanOrEqual(0);
        expect(
          details.some((d) => d.includes("sets_owner")),
          `[${phase}] ${details.join(" | ")}`,
        ).toBe(false);
        if (i === 0 || i === 2 || i === 3) {
          const workoutIdx = details.findIndex((d) =>
            d.includes("sqlite_autoindex_workouts_1"),
          );
          const setsIdx = details.findIndex((d) => d.includes("sets_entry"));
          expect(
            workoutIdx,
            `[${phase}] ${details.join(" | ")}`,
          ).toBeGreaterThan(entryIdx);
          expect(setsIdx, `[${phase}] ${details.join(" | ")}`).toBeGreaterThan(
            workoutIdx,
          );
        }
      }
    };

    assertPlans("before ANALYZE");

    // Populate many workouts across multiple owners so ANALYZE has realistic stats.
    const insW = raw.prepare(
      `INSERT INTO workouts (id, owner_id, title, started_at, started_at_ms, finished_at, source, private, sync_error)
       VALUES (?, ?, 'W', ?, ?, ?, 'app', 0, 0)`,
    );
    const insE = raw.prepare(
      `INSERT INTO exercise_entries (id, owner_id, workout_id, exercise_id, position, sync_error)
       VALUES (?, ?, ?, ?, ?, 0)`,
    );
    const insS = raw.prepare(
      `INSERT INTO sets (id, owner_id, workout_id, entry_id, position, type, weight_g, reps, completed_at, completed_at_ms, pr_kinds_json, sync_error)
       VALUES (?, ?, ?, ?, ?, 'normal', 80000, 8, ?, ?, '[]', 0)`,
    );
    raw.exec("BEGIN");
    const owners = [SAM, RIA, nextId(), nextId()];
    const baseMs = Date.parse("2025-01-01T09:00:00.000Z");
    for (let o = 0; o < owners.length; o++) {
      const owner = owners[o] as Uuid;
      for (let w = 0; w < 120; w++) {
        const wId = nextId();
        const ms = baseMs + w * 86_400_000;
        const iso = new Date(ms).toISOString();
        insW.run(wId, owner, iso, ms, iso);
        for (let ex = 0; ex < 3; ex++) {
          const eId = nextId();
          insE.run(
            eId,
            owner,
            wId,
            ex === 0 ? BENCH : ex === 1 ? SQUAT : "ex-3",
            ex,
          );
          for (let s = 0; s < 4; s++) {
            insS.run(nextId(), owner, wId, eId, s, iso, ms);
          }
        }
      }
    }
    raw.exec("COMMIT");
    raw.exec("ANALYZE");

    assertPlans("after ANALYZE");
    raw.close();
  });

  it("matches generic detectPrKinds across warmups, ties, same-startedAt, owners, and same-workout progression", async () => {
    const raw = new DatabaseSync(":memory:");
    const driver = createNodeSqliteDriver(raw);
    const store = await SqliteSyncStore.open(driver);
    const samWriter = createLocalWriter({ ownerId: SAM, generateId: nextId });
    const riaWriter = createLocalWriter({ ownerId: RIA, generateId: nextId });
    const sqliteDetect = createSqlitePrDetector(driver);

    const ids: Uuid[] = [];

    await store.transaction(async (tx) => {
      // Friend's heavy bench must be ignored.
      const riaW = nextId();
      const riaE = nextId();
      await riaWriter.createWorkout(tx, riaW, {
        title: "Ria",
        startedAt: "2026-12-01T09:00:00.000Z",
      });
      await riaWriter.createEntry(tx, riaE, {
        workoutId: riaW,
        exerciseId: BENCH,
        position: 0,
      });
      await riaWriter.createSet(tx, nextId(), {
        workoutId: riaW,
        entryId: riaE,
        position: 0,
        weightG: 300_000,
        reps: 10,
        completedAt: "2026-12-01T09:05:00.000Z",
      });

      // Sam's baseline workout (different exercise + warmup + incomplete + valid baseline).
      const w1 = nextId();
      const e1Squat = nextId();
      const e1Bench = nextId();
      await samWriter.createWorkout(tx, w1, {
        title: "Base",
        startedAt: "2026-12-01T09:00:00.000Z",
      });
      await samWriter.createEntry(tx, e1Squat, {
        workoutId: w1,
        exerciseId: SQUAT,
        position: 0,
      });
      await samWriter.createSet(tx, nextId(), {
        workoutId: w1,
        entryId: e1Squat,
        position: 0,
        weightG: 200_000,
        reps: 10,
        completedAt: "2026-12-01T09:05:00.000Z",
      });
      await samWriter.createEntry(tx, e1Bench, {
        workoutId: w1,
        exerciseId: BENCH,
        position: 1,
      });
      await samWriter.createSet(tx, nextId(), {
        workoutId: w1,
        entryId: e1Bench,
        position: 0,
        type: "warmup",
        weightG: 200_000,
        reps: 20,
        completedAt: "2026-12-01T09:06:00.000Z",
      });
      await samWriter.createSet(tx, nextId(), {
        workoutId: w1,
        entryId: e1Bench,
        position: 1,
        weightG: 200_000,
        reps: 20,
        completedAt: null,
      });
      const baseSet = nextId();
      ids.push(baseSet);
      await samWriter.createSet(tx, baseSet, {
        workoutId: w1,
        entryId: e1Bench,
        position: 2,
        weightG: 55_000,
        reps: 1,
        durationS: 30,
        distanceM: 100,
        completedAt: "2026-12-01T09:10:00.000Z",
      });
      const volBaseSet = nextId();
      ids.push(volBaseSet);
      await samWriter.createSet(tx, volBaseSet, {
        workoutId: w1,
        entryId: e1Bench,
        position: 3,
        weightG: 40_000,
        reps: 10,
        completedAt: "2026-12-01T09:15:00.000Z",
      });

      // Same-startedAt sibling workout at T2 (must not leak into w2b).
      const w2a = nextId();
      const e2a = nextId();
      await samWriter.createWorkout(tx, w2a, {
        title: "T2 A",
        startedAt: "2026-12-05T09:00:00.000Z",
      });
      await samWriter.createEntry(tx, e2a, {
        workoutId: w2a,
        exerciseId: BENCH,
        position: 0,
      });
      await samWriter.createSet(tx, nextId(), {
        workoutId: w2a,
        entryId: e2a,
        position: 0,
        weightG: 150_000,
        reps: 10,
        completedAt: "2026-12-05T09:05:00.000Z",
      });

      // Target workout at T2 (different ISO format for same instant).
      const w2b = nextId();
      const e2b = nextId();
      await samWriter.createWorkout(tx, w2b, {
        title: "T2 B",
        startedAt: "2026-12-05T09:00:00Z",
      });
      await samWriter.createEntry(tx, e2b, {
        workoutId: w2b,
        exerciseId: BENCH,
        position: 0,
      });
      // Exact Epley tie: 50 kg x 3 == 55 kg x 1 -> [].
      const tieSet = nextId();
      ids.push(tieSet);
      await samWriter.createSet(tx, tieSet, {
        workoutId: w2b,
        entryId: e2b,
        position: 0,
        weightG: 50_000,
        reps: 3,
        completedAt: "2026-12-05T09:05:00.000Z",
      });
      // Beats all 6 metrics!
      const sweepSet = nextId();
      ids.push(sweepSet);
      await samWriter.createSet(tx, sweepSet, {
        workoutId: w2b,
        entryId: e2b,
        position: 1,
        weightG: 60_000,
        reps: 12,
        durationS: 45,
        distanceM: 200,
        completedAt: "2026-12-05T09:10:00.000Z",
      });
      // Same-workout follow-up that does NOT beat sweepSet.
      const followSet = nextId();
      ids.push(followSet);
      await samWriter.createSet(tx, followSet, {
        workoutId: w2b,
        entryId: e2b,
        position: 2,
        weightG: 58_000,
        reps: 10,
        completedAt: "2026-12-05T09:15:00.000Z",
      });

      // Later workout at T3 (must be ignored by T2, and sees both T2 workouts).
      const w3 = nextId();
      const e3 = nextId();
      await samWriter.createWorkout(tx, w3, {
        title: "T3",
        startedAt: "2026-12-10T09:00:00.000Z",
      });
      await samWriter.createEntry(tx, e3, {
        workoutId: w3,
        exerciseId: BENCH,
        position: 0,
      });
      const t3Set = nextId();
      ids.push(t3Set);
      await samWriter.createSet(tx, t3Set, {
        workoutId: w3,
        entryId: e3,
        position: 0,
        weightG: 140_000,
        reps: 10,
        completedAt: "2026-12-10T09:05:00.000Z",
      });
    });

    await store.transaction(async (tx) => {
      for (const setId of ids) {
        const set = await tx.getSet(setId);
        if (!set) throw new Error("missing set");
        const fast = await sqliteDetect(tx, set);
        const generic = await detectPrKinds(tx, set);
        expect(fast).toEqual(generic);
      }
      // Verify recomputeWorkoutExercisePrs works with SQLite loader too.
      const sweep = await tx.getSet(ids[3] as Uuid);
      if (!sweep) throw new Error("missing sweep");
      const patched = await recomputeWorkoutExercisePrs(tx, samWriter, {
        ownerId: SAM,
        workoutId: sweep.workoutId,
        exerciseId: BENCH,
        loadPriorBest: (_tx, q) => readPriorExercisePrBests(driver, q),
      });
      expect(patched).toBe(1);
      expect((await tx.getSet(sweep.id))?.prKinds).toEqual([
        "weight",
        "oneRm",
        "volume",
        "reps",
        "duration",
        "distance",
      ]);
    });

    raw.close();
  });
});

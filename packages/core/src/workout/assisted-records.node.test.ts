import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  createLocalWriter,
  createNodeSqliteDriver,
  createPrDetector,
  createSqliteHevyPrRecompute,
  EVEN_SET,
  MemorySyncStore,
  type PrKind,
  recomputeAllPrs,
  recomputeExercisePrs,
  recomputeExercisePrsFromWorkout,
  recomputeWorkoutExercisePrs,
  type SqlDatabase,
  SqliteSyncStore,
  type StoredWorkoutSet,
  type SyncStore,
  type Uuid,
} from "../index.ts";
import {
  ASSISTED_RECORD_CASES,
  OTHER_RECORD_CASES,
  type RecordCase,
} from "./assisted-records.cases.ts";
import { createPrLoaders } from "./recount.ts";

const SAM: Uuid = "0193c8a1-0000-7000-8000-000000000001";
const CUSTOM_ASSISTED: Uuid = "0193c8a1-0000-7000-8000-0000000000c1";
const BAND_PULL_UP: Uuid = "b23030b6-e37b-53da-93b6-f083b72eafbc";
const PULLUPS: Uuid = "5f28e8c3-688e-5a8e-b353-ea61a2c106da";

const grams = (kg: number | null) => (kg === null ? null : kg * 1000);

async function openStores(): Promise<
  { name: string; store: SyncStore; db: SqlDatabase | null }[]
> {
  const db = createNodeSqliteDriver(new DatabaseSync(":memory:"));
  return [
    { name: "TypeScript", store: new MemorySyncStore(), db: null },
    { name: "SQL", store: await SqliteSyncStore.open(db), db },
  ];
}

async function run(
  store: SyncStore,
  db: SqlDatabase | null,
  exerciseId: Uuid,
  { workouts }: RecordCase,
) {
  let seq = 0;
  const id = (): Uuid =>
    `0193c8a1-0000-7000-9000-${String(++seq).padStart(12, "0")}`;
  const writer = createLocalWriter({ ownerId: SAM, generateId: id });
  const loaders = createPrLoaders(db);
  const detect = createPrDetector(loaders);
  const expected: PrKind[][] = [];
  const live: PrKind[][] = [];
  const setIds: Uuid[] = [];
  const workoutIds: Uuid[] = [];

  await store.transaction(async (tx) => {
    await writer.createCustomExercise(tx, CUSTOM_ASSISTED, {
      name: "Assisted Dip",
      kind: "assistedBodyweight",
    });
    for (const [w, sets] of workouts.entries()) {
      const workoutId = id();
      const entryId = id();
      workoutIds.push(workoutId);
      const day = String(w + 1).padStart(2, "0");
      await writer.createWorkout(tx, workoutId, {
        title: "W",
        startedAt: `2026-12-${day}T09:00:00.000Z`,
      });
      await writer.createEntry(tx, entryId, {
        workoutId,
        exerciseId,
        position: 0,
      });
      for (const [position, s] of sets.entries()) {
        const at = `2026-12-${day}T09:${String(position + 10)}:00.000Z`;
        const setId = id();
        await writer.createSet(tx, setId, {
          workoutId,
          entryId,
          position,
          type: s.warmup ? "warmup" : "normal",
          weightG: grams(s.lift[0]),
          reps: s.lift[1],
          completedAt: at,
          ...(s.right
            ? {
                side: "left" as const,
                otherWeightG: grams(s.right[0]),
                otherReps: s.right[1],
                otherCompletedAt: at,
              }
            : EVEN_SET),
        });
        setIds.push(setId);
        expected.push([...s.records]);
        live.push(
          await detect(tx, (await tx.getSet(setId)) as StoredWorkoutSet),
        );
      }
    }
  });

  const stored = () =>
    store.transaction((tx) =>
      Promise.all(setIds.map(async (s) => (await tx.getSet(s))?.prKinds)),
    );
  const clear = () =>
    store.transaction(async (tx) => {
      for (const s of setIds) await writer.patchSet(tx, s, { prKinds: [] });
    });

  const options = { ownerId: SAM, exerciseId, ...loaders };
  const results: Record<string, unknown> = { "a set as it's logged": live };
  const recomputes: Record<string, () => Promise<unknown>> = {
    everything: () =>
      store.transaction((tx) => recomputeAllPrs(tx, writer, SAM)),
    "one exercise": () =>
      store.transaction((tx) => recomputeExercisePrs(tx, writer, options)),
    "from the first workout": () =>
      store.transaction((tx) =>
        recomputeExercisePrsFromWorkout(tx, writer, {
          ...options,
          workoutId: workoutIds[0] as Uuid,
        }),
      ),
    "each workout alone": () =>
      store.transaction(async (tx) => {
        for (const workoutId of workoutIds)
          await recomputeWorkoutExercisePrs(tx, writer, {
            ...options,
            workoutId,
          });
      }),
  };
  if (db)
    // From the second workout, so the first comes from the SQL query.
    recomputes["after an import"] = () =>
      store.transaction(async (tx) => {
        const recompute = createSqliteHevyPrRecompute(db, SAM);
        for (const day of ["02", "01"])
          for (const { setId, prKinds } of (await recompute?.(tx, {
            earliestImportedStartedAt: `2026-12-${day}T09:00:00.000Z`,
          })) ?? [])
            await writer.patchSet(tx, setId, { prKinds: [...prKinds] });
      });
  for (const [name, recompute] of Object.entries(recomputes)) {
    await clear();
    await recompute();
    results[name] = await stored();
  }
  return { results, expected };
}

describe.each([
  ["Band Assisted Pull-Up", BAND_PULL_UP, ASSISTED_RECORD_CASES],
  ["a custom assisted exercise", CUSTOM_ASSISTED, ASSISTED_RECORD_CASES],
  ["Pullups", PULLUPS, OTHER_RECORD_CASES],
] as const)("records on %s", (_, exerciseId, cases) => {
  it.each(cases)("$name", async (recordCase) => {
    for (const { name, store, db } of await openStores()) {
      const { results, expected } = await run(
        store,
        db,
        exerciseId,
        recordCase,
      );
      for (const [path, records] of Object.entries(results))
        expect(records, `${name}, ${path}`).toEqual(expected);
    }
  });
});

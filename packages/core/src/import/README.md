# Hevy import

This folder turns Hevy CSV rows into local rows and outbox ops, following [docs/sync/import.md](../../../../docs/sync/import.md). It doesn't read the CSV, map exercise names, or decide PRs. Those come in as inputs.

## What callers provide

| Input | Type | Contract |
|---|---|---|
| rows | `Iterable<HevyCsvRow>` or `AsyncIterable<HevyCsvRow>` | One object per CSV data row, in file order, with every column as the raw string from the file: not trimmed, not unquoted beyond CSV quoting, `""` for an empty cell. The IDs hash these strings, so changing them later changes every imported ID. Add `weight_lbs` and `distance_miles` only if the export has them. |
| `mapExercise` | `(exerciseTitle) => Uuid \| null` | Gets the raw `exercise_title`. Returns a library exercise ID, or `null` for "no match", which makes a deterministic custom exercise. Must be a pure function of the title. If it changes between two imports of the same file, entries in the second import point at different exercises. Called once per distinct title per run. |
| `computePrKinds` | `(tx, set) => PrKind[]` | Called once per imported set, in `startedAt` order, inside the chunk's transaction. Every earlier set, local or imported, is already in `tx`, including the earlier sets of the same workout. Sets that start later are in `tx` too and must be ignored, and so must sets of a different workout with the same `startedAt`. |
| `recomputePrKinds` | `(tx, { earliestImportedStartedAt }) => { setId, prKinds }[]` | Runs once at the end of every import run, in one transaction. Returns existing sets whose flags should change. The importer patches only the ones that differ. |
| `timeZone` | IANA zone name | The phone's current zone. Hevy times without an offset are read in it. |
| `userId` | UUID | The signed-in user. Any case. |

## Using it

```ts
const prepared = await prepareHevyImport(rows, {
  store, userId, timeZone, mapExercise, computePrKinds, recomputePrKinds,
});
// prepared.counts: workoutsInFile, alreadyImported, deletedBefore,
// afterFirstLiteWorkout, unreadable, toImport,
// toImportIncludingAfterFirstLiteWorkout, firstLiteWorkoutStartedAt
// prepared.maybeHelp: assisted exercises with added weight, to ask about
const result = await prepared.run({
  includeAfterFirstLiteWorkout: userTurnedSwitchOn,
  addedWasHelp: userSaidHelp, // stores the weights in maybeHelp below 0
  onProgress: (p) => setProgress(p), // phase, workoutsDone / workoutsTotal, setsImported
  onChunkCommitted: () => engine.trigger("local_write"),
});
```

`prepareHevyImport` throws `HevyImportNotReadyError` until `firstSyncDone` is true, and each chunk checks it again. Settings' "N workouts skipped because you deleted them" comes from `readSyncDiagnostics` (`hevyDeletedSkippedCount`).

## Resuming

There's no import state to save. Each transaction holds whole workouts, so after a crash every workout is either fully written with its ops or absent. Running the same import again skips the written ones (their IDs exist locally) and writes the rest with the same IDs. The PR recompute runs at the end of every run, so it also finishes on the retry. `import.suite.ts` kills the import in the first, second, next-to-last and last chunk and in the PR pass, and checks that the retry leaves the same rows and the same outbox as an import that never died.

## Speed

`pnpm bench` runs `import.node.bench.ts`, which imports 400 workouts and 10,000 sets while tapping a live set every 25 ms. Transactions hold whole workouts up to 100 rows, about 11 ms each on `node:sqlite` when each row had its own statement, and less now. With `SqliteSyncStore`'s default idle checkpointing, live-set p95 stays under the 20 ms budget; with SQLite's default 1,000-page auto-checkpoint, live-set p95 spikes to 35 to 42 ms.

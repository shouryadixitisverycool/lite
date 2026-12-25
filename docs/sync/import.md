# Hevy import

Part of the [sync protocol](../sync-protocol.md). The CSV format and the exercise name mapping are in ARCHITECTURE.md.

An import is a lot of normal writes. It uses the same outbox, the same ops, the same push route and the same server code. The only special thing is that row IDs are deterministic, so importing the same file twice doesn't duplicate anything.

## Size

Two years at four workouts a week is about 400 workouts, 2,000 exercise entries and 10,000 sets. That's about 12,500 ops and 3 MiB of JSON. At 200 ops per batch it's around 63 pushes, about 10 seconds end to end.

A set logged during those 10 seconds goes into the outbox behind the import and syncs when the import has. Logging itself never waits for the network, so the user doesn't notice. An earlier draft had a separate outbox lane for imports. It needed cross-lane ordering rules that were easy to get wrong, to save a few seconds, so it's gone.

## On the phone

Import is disabled until this device's persisted `firstSyncDone` flag is `true` (see [first sync](push-pull.md#first-sync-and-full-resync)). Otherwise the skip rules below can't see workouts the user already has, and re-sent rows would overwrite edits made on another device.

1. `core` parses the CSV and groups rows into workouts, entries and sets with the algorithm below.
2. It maps exercise names (ARCHITECTURE.md, "Hevy import"). Unmatched names become custom exercises, unless a custom exercise with that deterministic ID already exists locally, in which case it's reused and no op is sent.
3. It skips any workout whose ID already exists locally (already imported, from this file or an earlier one), and any workout whose ID is in `hevyDeletedSkippedIds` (the server already said it's deleted, see below). It also skips, by default, workouts that start at or after the user's first workout logged in lite, because those were probably logged in both apps. "Logged in lite" means any of the user's own workouts whose `source` isn't `"hevy"`. The import screen shows these counts and has a switch to include the last group.
   Hevy writes help from a band or a machine as a plain weight, the same as added weight. When the workouts to import have a weight above 0 on an assisted exercise, the screen asks once for the whole file whether it was help. If it was, those weights are stored below 0, up to 500 kg. If it was added weight, the exercises' own offer to check old sets is closed on this phone. A custom exercise that an older app imported with another kind keeps it, so the screen doesn't ask about it. The IDs don't depend on the answer, and workouts that are already here don't change.
4. It builds the remaining workouts in `startedAt` order (ties in file order) and computes `prKinds` for each set against the history so far, the same way live logging does: each set is judged after every earlier set, including the earlier sets of the same workout, is in the transaction. Sets of a different workout with the same `startedAt` don't count as earlier history. A custom exercise that already exists keeps its stored `kind`, and PRs use that one.
5. It writes them to SQLite in transactions of whole workouts, up to 100 rows (workouts, entries and sets) each and at least one workout, so the UI thread never waits on one long transaction. Each transaction writes the rows and appends their ops: custom exercises first, then each workout followed by each of its entries, each entry followed by its sets. Every transaction first checks `firstSyncDone` again and skips workouts that appeared locally since the import started (from a pull, or a second import running at the same time).
6. After the last chunk, `core` recomputes `prKinds` on existing app-logged sets whose PR status changed now that older history exists, and appends patches for them. This step runs at the end of every import, even one that wrote nothing, so an import killed before this step finishes it the next time the user runs the import. The recompute starts from the earliest workout from the file that is on the device, including workouts an earlier, interrupted run wrote.

Between transactions, and every 250 rows while grouping, `core` yields to the event loop, so a set the user logs during an import commits after at most one chunk.

The first draft said 25 workouts per transaction. A two-year import has about 31 rows per workout, and on `node:sqlite` a transaction costs about 3.5 ms plus 75 µs per row, so 25 workouts held the store for about 100 ms on a fast machine, and a live set waited behind it. 100 rows is about 11 ms there. A phone is slower. Those times are from when each row had its own statement. Each workout is now written in bulk, which is faster. See `packages/core/src/import/import-bench.node.test.ts`.

The import is resumable without any import-specific state. If the app dies mid-import, the committed chunks are ordinary local rows and outbox ops. Running the same import again skips those workouts (their IDs exist locally) and writes the rest with the same IDs, so nothing is duplicated or lost.

Imported workouts show in history as soon as they're in SQLite. Syncing them happens in the background.

## Grouping rows

The CSV has one row per set. Read rows in file order.

- A **workout** is all rows with the same (`title`, `start_time`), as raw strings. If the same pair appears again after rows of a different workout, it's a second workout with the same pair. Give it occurrence number 1, the next 2, and so on. The first has occurrence 0.
- An **entry** is a run of consecutive rows within one workout that have the same `exercise_title` and the same `superset_id`. When either changes, a new entry starts. So bench, rows, bench gives three entries. `n` is the entry's index in the workout, from 0.
- A **set** is one row. `set_index` is the raw column value. If two rows in one entry have the same `set_index` (a malformed file), the second and later ones use `<set_index>#<k>` with `k` counting from 1. If `<set_index>#<k>` is itself already a `set_index` in that entry, `k` keeps counting until the name is unused, so two sets in one entry never share an ID.
- The workout name joins fields with colons, and timestamps contain colons, so two different workouts can hash the same name: (`2024-01-15 07:30`, `00:Push`) and (`2024-01-15 07:30:00`, `Push`). It needs a title that starts with the other workout's seconds, so the name format stays as it is. If it happens within one file, the later workout is skipped as unreadable. Across two files, the second file's workout counts as already imported.

## Deterministic IDs

Import rows get UUIDv5 IDs in the namespace `NS_HEVY` = `7d3e9a14-5c2b-4f86-a1d4-9b6c3e8f2a02`, in `packages/core/src/protocol/ids.ts`. `userId` is written lowercase and hyphenated. Golden vectors in `packages/core/src/import/group.test.ts`, checked against Python's `uuid.uuid5`, pin every name format.

| Row | Name hashed |
|---|---|
| workout | `<userId>:<start_time>:<title>:<occurrence>` |
| exerciseEntry | `<workoutId>:<n>` |
| set | `<entryId>:<set_index>` |
| custom exercise | `<userId>:custom:<exercise_title>` |

All CSV values in the hash are the raw strings, untrimmed. Op IDs are still fresh UUIDv7s.

Since `core` skips workouts that already exist locally, re-importing a file only sends workouts that are new. A workout the user deleted after importing it may still be imported again on a device that never had it, and the server rejects it with `deleted`. The rejection handling for `source: "hevy"` workouts is silent, so the user sees the workout appear and then disappear on the next sync, with no message. Before deleting the local workout on a `deleted` rejection, check that its `source` is `"hevy"`. If the local row is already gone (deleted on this device before the push), use the `source` in the rejected workout op's own fields. Settings shows "N workouts skipped because you deleted them" from those only, counting distinct `deletedId`s where `deletedEntity` is `workout`. The IDs are kept in `hevyDeletedSkippedIds`, and later imports skip them, so a deleted workout is sent at most once per device. One case slips through: if the workout's create was already accepted, the local row is gone, and the rejection arrives on an entry or set, the op has no `source` to check. The next import writes the workout again, it shows on the device until that push comes back, and the create's rejection records it then.

That also means "delete everything and import again" doesn't work. The IDs are tombstones. Fixing it needs a per-import salt in the IDs, left for later.

## Field mapping

Check this table against a real export in week 1 and fix it in this file.

| Hevy column | lite field | Rule |
|---|---|---|
| `title` | `workout.title` | Trim. Empty becomes "Workout". Cut to 100 characters. |
| `start_time`, `end_time` | `startedAt`, `finishedAt` | Hevy writes local time without an offset (to be checked). Read it in the phone's current IANA time zone and convert to UTC. Accepted formats: `2024-01-15 07:30[:05]`, the same with `T`, and Hevy's `15 Jan 2024, 07:30`. A string with `Z` or an offset uses it. A time that happens twice when clocks go back is the first one; a time skipped when clocks go forward moves forward by the gap (02:30 becomes 03:30). An `end_time` in the repeated hour that reads as before `start_time` uses the second pass through that hour. A missing or unreadable `end_time`, or one still before `start_time`, becomes `start_time`. |
| `description` | `workout.notes` | Trim. Empty becomes `null`. Cut to 2,000 characters. |
| `exercise_title` | `exerciseEntry.exerciseId` | Mapping table, else a custom exercise. Custom exercise names are trimmed and cut to 100 characters. An empty name becomes "Exercise". |
| (none) | `exerciseEntry.position` | `n`, the entry's index in the workout |
| (none) | `customExercise.kind` | From the oldest workout (by `startedAt`, unreadable starts last, ties in file order) that has a row with that raw title and any number filled, using that workout's first such row. Oldest, not first in the file, so exports of the same history agree whatever their row order: the server can't change `kind` after the first device creates it. Rules, checked in order (first match wins). "Filled" means the cell parses as a number, including `0`. `rpe` doesn't count. "Weight" means `weight_kg` or `weight_lbs`, "distance" means `distance_km` or `distance_miles`: distance → `distanceDuration`; weight and reps → `weightReps`; weight and duration → `weightDuration`; weight only → `weightReps`; reps without weight (with or without a duration) → `repsOnly`; duration only → `duration`; no row with numbers → `weightReps`. Then, when that gives `weightReps` or `repsOnly` and the title has the word "assisted" but not "non-assisted", like "Pull Up (Assisted)", it's `assistedBodyweight`. |
| (none) | `set.position` | The set's index in its entry, from 0, in file order. (The `#k` suffix for duplicate `set_index` values is only for the ID hash.) |
| `superset_id` | `exerciseEntry.supersetGroup` | Empty is `null`. Otherwise number distinct values in order of first appearance in the workout, from 0. |
| `exercise_notes` | `exerciseEntry.notes` | Same rules as `description` |
| `set_type` | `set.type` | `normal` → `normal`, `warmup` → `warmup`, `dropset` → `drop`, `failure` → `failure`. Anything else → `normal`. |
| `weight_kg` | `set.weightG` | `round(weight_kg × 1000)`. Empty is `null`. If the export has `weight_lbs` instead (imperial accounts, to be checked), `round(weight_lbs × 453.59237)`. Negative when the person says it was help (step 3). |
| `reps` | `set.reps` | Parse as a number and round (`"8.0"` is 8). Empty is `null`. |
| `distance_km` | `set.distanceM` | `round(distance_km × 1000)`. Empty is `null`. For `distance_miles`, `round(miles × 1609.344)`. |
| `duration_seconds` | `set.durationS` | Parse and round. Empty is `null`. |
| `rpe` | `set.rpe` | Round to the nearest 0.5. Outside 1 to 10 becomes `null`. |
| (none) | `set.completedAt` | The workout's `startedAt`. Every imported set is completed. |
| (none) | `workout.source` | `"hevy"` |

Out-of-range numbers are clamped to the limits in [data-model.md](data-model.md), and a number that doesn't parse becomes `null`, so a strange file can't produce `invalid` rejections. Numbers are plain decimals (`8`, `8.0`, `.5`, `1e3`); `12,5` is read as 12.5, but `1,000` (a thousands separator, or three decimals) doesn't parse; anything else, like `0x10` or `Infinity`, doesn't parse. Text fields drop NUL characters, which the server rejects, and are cut without splitting a surrogate pair. A workout whose `start_time` doesn't parse is skipped and counted on the import screen.

## Batches and friends

Import ops are ordinary outbox rows, so batches are the next 200 ops in `seq` order. A workout can be split across two batches, and a friend might see it half-imported for a second.

Imported workouts have `finishedAt` set, so friends receive them through pull. Friends screens pick "last workout" by `startedAt`, so a two-year-old workout doesn't show as new. Each import batch sends a live `changed` to friends, which the hub coalesces.

## Server side

An import batch is a normal push. It holds the user's counter lock for the whole transaction, so a push from the user's other device waits until it's done. With pgx batching, 200 ops should take under 150 ms on the server. See the [performance budget](server.md#performance-budget).

The server doesn't know a push is an import, apart from `source: "hevy"` on workouts. It doesn't need to.

## Progress and failure

- Settings shows "Uploading: 4,200 changes left" from the outbox count.
- The import survives app restarts. It's just outbox rows.
- A rejected import op is handled like any rejection.
- There's no cancel button in month one.

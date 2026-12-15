# Hevy import

Part of the [sync protocol](../sync-protocol.md). The CSV format and the exercise name mapping are in ARCHITECTURE.md.

An import is a lot of normal writes. It uses the same outbox, the same ops, the same push route and the same server code. The only special thing is that row IDs are deterministic, so importing the same file twice doesn't duplicate anything.

## Size

Two years at four workouts a week is about 400 workouts, 2,000 exercise entries and 10,000 sets. That's about 12,500 ops and 3 MiB of JSON. At 200 ops per batch it's around 63 pushes, about 10 seconds end to end.

A set logged during those 10 seconds goes into the outbox behind the import and syncs when the import has. Logging itself never waits for the network, so the user doesn't notice. An earlier draft had a separate outbox lane for imports. It needed cross-lane ordering rules that were easy to get wrong, to save a few seconds, so it's gone.

## On the phone

1. `core` parses the CSV and groups rows into workouts, entries and sets with the algorithm below.
2. It maps exercise names (ARCHITECTURE.md, "Hevy import"). Unmatched names become custom exercises.
3. It skips any workout whose ID already exists locally (already imported, from this file or an earlier one). It also skips, by default, workouts that start after the user's first workout logged in lite, because those were probably logged in both apps. The import screen shows both counts and has a switch to include the second group.
4. It builds the remaining workouts in `startedAt` order and computes `prKinds` for each set against the history so far, the same way live logging does.
5. It writes them to SQLite 25 workouts per transaction, so the UI thread never waits on one long transaction. Each transaction writes the rows and appends their ops: custom exercises first, then each workout, its entries, and their sets.
6. After the last chunk, `core` recomputes `prKinds` on existing app-logged sets whose PR status changed now that older history exists, and appends patches for them. It sends them in groups of at most 20 workouts per outbox transaction, to keep any one `rev` small (see [server.md](server.md#pull)).

Imported workouts show in history as soon as they're in SQLite. Syncing them happens in the background.

## Grouping rows

The CSV has one row per set. Read rows in file order.

- A **workout** is all rows with the same (`title`, `start_time`), as raw strings. If the same pair appears again after rows of a different workout, it's a second workout with the same pair. Give it occurrence number 1, the next 2, and so on. The first has occurrence 0.
- An **entry** is a run of consecutive rows within one workout that have the same `exercise_title` and the same `superset_id`. When either changes, a new entry starts. So bench, rows, bench gives three entries. `n` is the entry's index in the workout, from 0.
- A **set** is one row. `set_index` is the raw column value. If two rows in one entry have the same `set_index` (a malformed file), the second and later ones use `<set_index>#<k>` with `k` counting from 1.

## Deterministic IDs

Import rows get UUIDv5 IDs in the namespace `NS_HEVY`, a constant in `packages/protocol`. `userId` is written lowercase and hyphenated.

| Row | Name hashed |
|---|---|
| workout | `<userId>:<start_time>:<title>:<occurrence>` |
| exerciseEntry | `<workoutId>:<n>` |
| set | `<entryId>:<set_index>` |
| custom exercise | `<userId>:custom:<exercise_title>` |

All CSV values in the hash are the raw strings, untrimmed. Op IDs are still fresh UUIDv7s.

Since `core` skips workouts that already exist locally, re-importing a file only sends workouts that are new. A workout the user deleted after importing it may still be imported again on a device that never had it, and the server rejects it with `deleted`. The rejection handling for `source: "hevy"` workouts is silent, so the user sees the workout appear and then disappear on the next sync, with no message. Settings shows "N workouts skipped because you deleted them" from the count of those rejections.

That also means "delete everything and import again" doesn't work. The IDs are tombstones. Fixing it needs a per-import salt in the IDs, left for later.

## Field mapping

Check this table against a real export in week 1 and fix it in this file.

| Hevy column | lite field | Rule |
|---|---|---|
| `title` | `workout.title` | Trim. Empty becomes "Workout". Cut to 100 characters. |
| `start_time`, `end_time` | `startedAt`, `finishedAt` | Hevy writes local time without an offset (to be checked). Read it in the phone's current time zone and convert to UTC. A missing `end_time` becomes `start_time`. |
| `description` | `workout.notes` | Trim. Empty becomes `null`. Cut to 2,000 characters. |
| `exercise_title` | `exerciseEntry.exerciseId` | Mapping table, else a custom exercise. Custom exercise names are cut to 100 characters. |
| `superset_id` | `exerciseEntry.supersetGroup` | Empty is `null`. Otherwise number distinct values in order of first appearance in the workout, from 0. |
| `exercise_notes` | `exerciseEntry.notes` | Same rules as `description` |
| `set_type` | `set.type` | `normal` → `normal`, `warmup` → `warmup`, `dropset` → `drop`, `failure` → `failure`. Anything else → `normal`. |
| `weight_kg` | `set.weightG` | `round(weight_kg × 1000)`. Empty is `null`. |
| `reps` | `set.reps` | Integer. Empty is `null`. |
| `distance_km` | `set.distanceM` | `round(distance_km × 1000)` |
| `duration_seconds` | `set.durationS` | Integer |
| `rpe` | `set.rpe` | Round to the nearest 0.5. Outside 1 to 10 becomes `null`. |
| (none) | `set.completedAt` | The workout's `startedAt`. Every imported set is completed. |
| (none) | `workout.source` | `"hevy"` |

Out-of-range numbers are clamped to the limits in [data-model.md](data-model.md), so a strange file can't produce `invalid` rejections.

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

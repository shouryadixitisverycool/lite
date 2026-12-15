# Hevy import

Part of the [sync protocol](../sync-protocol.md). The CSV format and the exercise name mapping are in ARCHITECTURE.md.

An import is a lot of normal writes. It uses the same ops, the same push route and the same server code. Three things are different: the IDs are deterministic, the ops go in their own outbox lane, and the client splits batches at workout boundaries.

## Size

Two years at four workouts a week is about 400 workouts, 2,000 exercise entries and 10,000 sets. That's about 12,500 ops and 3 MiB of JSON. At 200 ops per batch it's around 63 pushes.

## On the phone

1. `core` parses the CSV and maps exercise names (ARCHITECTURE.md, "Hevy import").
2. Unmatched names become custom exercises. Their create ops go in **lane 0**, because they're few and new workouts may use them right away.
3. `core` builds workouts in `startedAt` order and computes `prKinds` for each set against the history so far, the same way live logging does.
4. It writes them to SQLite 25 workouts per transaction, so the UI thread never waits on one long transaction. Each transaction writes the rows and their ops in **lane 1**, in order: workout, then each entry, then its sets.
5. After the last chunk, `core` recomputes `prKinds` on any existing app-logged sets whose PR status changed, now that older history exists. Those patches go in lane 0.

Imported workouts show in history as soon as they're in SQLite. Syncing them happens in the background.

## Deterministic IDs

Re-importing the same file must not duplicate anything. So import rows get UUIDv5 IDs from the source data, in the namespace `NS_HEVY` (a constant in `packages/protocol`):

| Row | Name hashed |
|---|---|
| workout | `<userId>:<start_time>:<title>` |
| exerciseEntry | `<workoutId>:<n>`, where `n` is the exercise's position within the workout, counting from 0 in CSV row order |
| set | `<entryId>:<set_index>` |
| custom exercise | `<userId>:custom:<exercise_title>` |

`start_time` and `title` are the raw CSV strings, untrimmed. Op IDs are still fresh UUIDv7s.

Re-importing upserts the same rows with the same values, which changes nothing. A workout the user deleted after importing stays deleted: the server rejects the re-import ops with `deleted`, and the client drops them. If the user edited an imported set, re-importing reverts the fields the CSV sets. That's what "import again" means.

## The import lane

The sync client sends lane 1 only when lane 0 is empty. Logging a set during an import adds a lane-0 op, which goes out in the next push, ahead of the remaining import. The longest a normal op waits is one import batch in flight, about 300 ms.

One catch: an op in lane 0 must not reach the server before the create it depends on. So before appending a lane-0 op, `core` checks for pending lane-1 ops on the same workout (for workouts, entries and sets) or the same row (anything else). If there are any, the new op goes in lane 1 too, after them. That covers a user editing an imported workout before it has synced. The `outbox_row` index makes the check one lookup. For workout children, `core` checks the workout's ID and the row's ID.

## Batching

For lane 1, the batch builder ends a batch at a workout boundary: it adds whole workouts until the next one wouldn't fit in 200 ops. A workout with more than 200 ops (rare) goes out alone, split across batches in `seq` order. Friends may see that one half-imported for a second.

Imported workouts have `finishedAt` set, so friends receive them through pull. Friends screens sort by `startedAt`, so a two-year-old workout doesn't show as "last workout". Every import batch triggers a live `changed` to friends, rate-limited to one per second per socket.

## Server side

An import batch is a normal push. It holds the user's counter lock for the whole transaction, so a push from the user's other device waits until it's done. With pgx batching, 200 ops should take under 100 ms on the server. See the [performance budget](server.md#performance-budget).

The server doesn't know a push is an import, apart from `source: "hevy"` on workouts. It doesn't need to.

## Progress and failure

- Settings shows "Uploading import: 4,200 of 12,500" from the lane-1 count.
- The import survives app restarts. It's just outbox rows.
- A rejected import op is handled like any rejection. A file that maps badly shows up as `invalid` rejections in "N changes couldn't sync", and the local rows stay.
- There's no cancel button in month one. Deleting imported workouts afterwards works like any delete. Their IDs become tombstones, so importing the same file again skips those workouts. That's usually what the user wants, but it means "delete everything and import again" doesn't work. Fixing that needs a per-import salt in the IDs, left for later.

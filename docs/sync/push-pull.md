# Push, pull, conflicts and visibility

Part of the [sync protocol](../sync-protocol.md). Entity fields are in [data-model.md](data-model.md).

## Operations: field patches

An operation changes one row:

```json
{
  "opId": "0193c8a1-7e2f-7b40-9c51-3f0e6d2a4b10",
  "entity": "set",
  "id": "0193c8a1-6d00-7a11-8f3e-0c9b5a1e2f33",
  "kind": "upsert",
  "fields": { "completedAt": "2026-12-15T09:31:12.004Z", "reps": 8 }
}
```

| Field | Notes |
|---|---|
| `opId` | UUIDv7. The server applies each `opId` at most once per user. |
| `entity` | `profile`, `workout`, `exerciseEntry`, `set`, `routine`, `routineFolder`, `customExercise`, `bodyWeight`, `exerciseNote`, `exerciseSetting`, `inboxMark`, `reaction`, `comment` |
| `id` | The row's ID |
| `kind` | `upsert` or `delete` |
| `fields` | For `upsert`, the fields to set. Omitted for `delete`. |

`upsert` creates the row if the ID is new and patches it otherwise. `delete` turns the row into a tombstone. Deleting an ID the server has never seen, or one that's already a tombstone, is `applied` and writes nothing. The first happens when the row's create was rejected. The second happens when two devices delete the same row.

Only some entities can be deleted: `workout`, `exerciseEntry`, `set`, `routine`, `routineFolder`, `bodyWeight`, `comment`. A `delete` on `profile`, `customExercise`, `exerciseNote`, `exerciseSetting`, `inboxMark` or `reaction` is `invalid`. An exercise uses `archived`, a note `text: null` and a reaction `removed` instead. Settings and inbox marks stay, and the profile can't be deleted through sync.

### Why field patches

We looked at two other shapes.

- **Domain operations** like `completeSet` or `startWorkout`. These say what the user meant, but the server would need to know what each one does. That logic already lives in `core` in TypeScript, and writing it again in Go means two copies that drift. With field patches, the server only validates and stores.
- **Whole-row upserts.** Simple, but two devices editing different fields of the same row clobber each other. Worse, an old app that doesn't know a new field sends the row without it and wipes it.

Field patches give last-write-wins per field for free: the server writes exactly the fields in the patch. They also keep old apps safe across protocol versions, since an app never sends a field it doesn't know.

## The outbox

Each device has an `outbox` table in SQLite:

```sql
CREATE TABLE outbox (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT, -- send order
  op_id      TEXT NOT NULL UNIQUE,              -- UUIDv7
  entity     TEXT NOT NULL,
  row_id     TEXT NOT NULL,
  kind       TEXT NOT NULL,                     -- 'upsert' | 'delete'
  fields     TEXT,                              -- JSON object, NULL for delete
  created_at INTEGER NOT NULL,                  -- device ms, for debugging
  min_protocol INTEGER NOT NULL DEFAULT 1       -- lowest version that knows the op
);
CREATE INDEX outbox_row ON outbox (row_id);
```

Rules for `core`:

1. Every local change writes the row and appends its operation in **one SQLite transaction**. Never one without the other.
2. The op's `fields` holds only the fields that change. Creating a row includes all its required fields.
3. Changes that happen together go in one transaction, with one op per row. Finishing a workout is one op on the workout plus one delete per incomplete set (decision 11).
4. Never reorder, merge or edit pending ops in month one. Send them in `seq` order. A UI that changes a value many times (a stepper) writes once when the user commits the value, not on every tick. There are two exceptions. Marking a workout private goes to the front, because the patch has to arrive before the sets it hides. See [offline](social.md#offline). An op the server is too old for waits while later ones pass it, and deleting the routine on this device drops it. See [a server older than the app](../sync-protocol.md#a-server-older-than-the-app).
5. When an app update changes the shape of an op (a breaking protocol change), the app's SQLite migration rewrites pending outbox rows to the new shape. If it can't, it drops them and records each in `sync_errors`.

## The sync loop

The sync client runs one loop per device. Push and pull never overlap.

One cycle:

1. Push batches from the head of the outbox until nothing is left that the server knows. If a push fails, the cycle ends there and backs off. It doesn't pull.
2. Pull pages until `hasMore` is false. If a pull fails, the cycle ends and backs off.

Triggers (app foreground, network back, a local write, a live `hello` or `changed`, pull to refresh) mark the loop dirty. If a cycle is running, another runs right after it, and only one: any number of triggers during a cycle add up to one follow-up. Otherwise one starts at once. Failures back off as in [retries](../sync-protocol.md#retries-and-backoff), and the triggers listed there cut a backoff short.

The loop runs while the app is open. On Android it also runs while the workout foreground service is up, with the app in the background, so a workout logged with the phone in a pocket still reaches friends. Local writes and the other triggers keep marking it dirty there. The [live socket](live-and-watch.md#connecting) may be closed then, so no live trigger arrives, but push and pull work the same. Running the loop with the app closed and no workout in progress is [left for later](../sync-protocol.md#left-for-later-on-purpose).

Running push and pull in one loop closes a race. If a pull's snapshot were taken while a push was in flight, the page could lack a set that the push just sent. The push response would clear the outbox row, and the page would then delete the set locally as "not on the server". With one loop, every page is fetched after the previous push committed. Writes the user makes while a page is in flight are pending ops, and the [pending-op rules](#pending-ops-win-locally) protect them.

## Push

`POST /v1/sync/push`

```json
{
  "ops": [ { "opId": "...", "entity": "workout", "id": "...", "kind": "upsert", "fields": { ... } } ]
}
```

### Batching

A batch is up to 200 ops or about 256 KiB of JSON from the head of the outbox, in `seq` order, whichever comes first. The client doesn't compress pushes.

### Request-level errors

The server rejects a whole push only when it can't trust anything in it: bad auth (`401`), bad protocol header (`426`, `400`), a body that isn't JSON or has no `ops` array, or an op with a missing or non-UUID `opId` (`400 bad_request`), or too many ops or bytes (`413`). Anything wrong inside a single op, including an unknown `kind` or `fields` that isn't an object, is an op-level `invalid`. One bad op can't block the outbox.

### What the server does

1. Check auth and `X-Lite-Protocol`. The transaction runs at `READ COMMITTED`, so checks made after the lock below see every commit before it, including a friendship that was just deleted.
2. Begin a transaction. Make sure the user's `sync_state` row exists (`INSERT ... ON CONFLICT DO NOTHING`), then lock it with `SELECT ... FROM sync_state ... FOR UPDATE`. A push with reactions or comments also locks the rows of the friends whose workouts it touches, in the same statement, in user ID order (see [social.md](social.md#push)). The row lock serializes pushes from one user's devices, so their `rev` order is their commit order.
3. For each op, in array order:
   1. Look up `(user_id, op_id)` in `applied_ops`. If it was `applied` before, return `duplicate` and skip the op. If it was `rejected` before, return `rejected` again with the stored `code`, `message`, `deletedEntity` and `deletedId`, and a freshly loaded `current`. Retries always get the original answer.
   2. Validate (below). On failure, record and return `rejected` with a code.
   3. On the first op that passes, take the next `rev`: `UPDATE sync_state SET rev = rev + 1 ... RETURNING rev`. Every row this push writes gets that one `rev`.
   4. Write. For `upsert`, insert or update only the listed columns, and set `rev` and `updated_at`. For a child row (`exerciseEntry`, `set`), also set the parent workout's `rev` and `updated_at`, so pull sees the workout as changed. For `delete`, mark the row deleted, cascade to children, and bump the workout. A reaction or comment bumps its workout with the next `rev` of the workout's owner, and leaves the workout's `updated_at` alone.
   After the last op, take the next `friend_rev` for each owner whose friends can see a change, and stamp it on those workouts and custom exercises.
   5. Record `(user_id, op_id, status, code, deleted_entity, deleted_id, message, rev)` in `applied_ops`. `rev` is `NULL` for a rejection.
4. Commit. If anything was applied, notify the live hub (see [live-and-watch.md](live-and-watch.md)). A retried batch that's all duplicates doesn't bump `rev` or wake anyone.

A rejected op writes nothing and doesn't stop the batch. Ops after it still apply. If the transaction fails as a whole (database error, timeout), the server answers `503` and nothing in the batch was applied, so the client retries the same batch.

Ops in a batch depend on earlier ones (a set's entry may be created three ops earlier), so the server can't send every write blind. A good shape is two round trips: one pgx batch that loads `applied_ops` and every referenced row and parent, then validation in Go that tracks creates and deletes made earlier in the same push, then one pgx batch with all the writes.

### Validation

Checks run in this order. The first failure gives the code.

| Order | Code | When |
|---|---|---|
| 1 | `too_large` | `fields` over 16 KiB |
| 2 | `invalid` | Shape only, no database: unknown `entity` or `kind`, `id` or a parent reference (`workoutId`, `entryId`, `setId`) not a UUID, `fields` missing or not an object on an `upsert`, a `delete` on an entity that can't be deleted |
| 3 | `forbidden` | The row exists and belongs to another user. A parent (`workoutId`, `entryId`) belongs to another user. A reaction or comment on a workout you can't see: private, deleted, not a friend's, or not there at all. All of these give the same message. Deleting a comment when you're neither its author nor the workout's owner. A `profile` op whose `id` isn't the caller's user ID. Not for an `exerciseNote`, an `exerciseSetting` or an `inboxMark`: someone else's gets the same `not_found` or `invalid` as a missing one, because friends can work out its ID. |
| 4 | `deleted` | Checked top down: the workout, then the entry, then the row itself. The first tombstone found is reported in `deletedEntity` and `deletedId`. `delete` and `reaction` ops skip this check. For a `comment`, only the comment's own tombstone counts, because a deleted workout is already `forbidden`. |
| 5 | `not_found` | An `upsert` whose ID is new and doesn't include every required field, or a parent that doesn't exist (for a reaction or comment, that's `forbidden`). A `profile` upsert when the caller has no profile row (sign-up creates it). A `delete` skips this check. |
| 6 | `invalid` | Field values: unknown field, wrong type, out of range, changing an immutable field, parent mismatch (a set's `workoutId` doesn't match its entry's), a reaction to a deleted or incomplete set or to your own workout, a reaction whose ID doesn't match its author and target, an exercise note or setting whose ID doesn't match its owner and exercise, an inbox mark whose ID doesn't match its owner and key, a 51st comment by one person on one workout |

An `upsert` for a new ID with every required field is a create. A new ID without them is `not_found` (except `profile`, which is never created through sync). There's no other case.

### Response

`200`, with one result per op in the same order:

```json
{
  "rev": 418,
  "results": [
    { "opId": "...", "status": "applied" },
    { "opId": "...", "status": "duplicate" },
    { "opId": "...", "status": "rejected", "code": "deleted",
      "deletedEntity": "workout", "deletedId": "0193...",
      "message": "workout 0193... is deleted", "current": null }
  ]
}
```

- `current` is only on rejections. It's the server's copy of the row as it would appear in pull, loaded after all of the push's writes inside the same transaction so it includes everything earlier and later ops in the batch applied. It's `null` unless the row exists, is live, and belongs to the caller, so a rejection never leaks another user's data. For a `set` or `exerciseEntry`, `current` is the whole parent workout whenever that parent workout exists, is live, and belongs to the caller (including when the child ID itself is new), since that's the unit pull uses.
- `deletedEntity` and `deletedId` are only on `deleted`. They name the tombstone that caused it: the row itself, its entry or its workout.

### Handling the response

In one SQLite transaction, the client deletes every outbox row whose op came back `applied`, `duplicate` or `rejected`, then handles rejections.

### Rejected operations

A rejection means the device's copy of the row is wrong. The client makes its copy match the server and tells the user only when they lose something they'd notice.

| Code | Client does |
|---|---|
| `deleted` | Delete the tombstoned row (`deletedId`) and its children locally, and drop pending outbox ops for them. If `deletedEntity` is `workout`, the workout is yours, the user is looking at it, and its `source` is `"app"`, show "This workout was deleted on another device". Tell the author about each new comment dropped with it. Otherwise say nothing. |
| `forbidden`, `invalid` or `not_found` on a `reaction` | Expected race (the friendship ended, or the workout or set was deleted, hidden or un-completed). Delete the local reaction and its queued ops. If the refused op was a change to an existing reaction, keep a queued `removed: true`, or the old reaction would come back with the workout. Say nothing. |
| `forbidden` or `invalid` on a new `comment` | Usually the same race. Delete the local comment and tell the author it wasn't posted. |
| `forbidden` or `invalid` on a `comment` delete | The comment is still on the server. Leave the local one where it is. Say nothing. |
| `not_found` on a `routine` edit | A server restored from a backup lost the routine, and a pending op kept it here through the `reset`. Queue the whole routine at the front of the outbox, then its `weekdays` and `rightSides` in ops of their own. If that create is refused too, or the row already has `sync_error = 1`, treat it as anything else. |
| Anything else | A bug. First mark the local row `sync_error = 1` and add a line to the `sync_errors` table with the code and message. Then, if `current` is not null, apply it the same way as a pull, with the [pending-op rules](#pending-ops-win-locally). Since replacement keeps `sync_error` rows, a rejected new set survives even though `current` doesn't contain it. No data is lost. Settings shows "N changes couldn't sync" with the details, so someone can file a bug. |

The client never sends a rejected op again. It would get the same answer.

## Pull

`GET /v1/sync/pull?cursor=<opaque>&limit=1000`

Leave out `cursor` for a first sync.

### Response

```json
{
  "serverTime": "2026-12-15T09:40:01.250Z",
  "owners": [
    { "userId": "a1...", "self": true,  "displayName": "Sam", "friendsSince": null },
    { "userId": "b2...", "self": false, "displayName": "Ria", "friendsSince": "2026-12-14T18:00:00.000Z", "invited": true }
  ],
  "profile": { "id": "a1...", "displayName": "Sam", "weightUnit": "kg", "privateByDefault": false, "updatedAt": "..." },
  "workouts": [
    {
      "id": "...", "ownerId": "b2...", "updatedAt": "...",
      "title": "Push", "notes": null, "startedAt": "...", "finishedAt": "...",
      "routineId": null, "source": "app", "private": false,
      "entries": [
        { "id": "...", "exerciseId": "...", "position": 0, "supersetGroup": null, "restSeconds": 120, "sides": null, "notes": null,
          "sets": [ { "id": "...", "position": 0, "type": "normal", "weightG": 100000, "reps": 5,
                      "durationS": null, "distanceM": null, "rpe": 8, "completedAt": "...", "prKinds": ["weight"] } ] }
      ],
      "reactions": [ { "id": "...", "ownerId": "c3...", "setId": null, "emoji": "🔥", "updatedAt": "..." } ],
      "comments": [ { "id": "...", "ownerId": "a1...", "text": "Nice bench", "createdAt": "..." } ]
    }
  ],
  "people": [ { "userId": "a1...", "displayName": "Sam" }, { "userId": "c3...", "displayName": "Dan" } ],
  "customExercises": [ ... ],
  "routines": [ ... ],
  "routineFolders": [ ... ],
  "bodyWeights": [ ... ],
  "exerciseNotes": [ { "id": "...", "ownerId": "a1...", "updatedAt": "...", "exerciseId": "...", "text": "Seat 4" } ],
  "exerciseSettings": [ { "id": "...", "ownerId": "a1...", "updatedAt": "...", "exerciseId": "...", "doneAs": "leftRight" } ],
  "inboxMarks": [ { "id": "...", "ownerId": "a1...", "updatedAt": "...", "key": "all", "seenAt": "...", "clearedAt": null } ],
  "reactions": [],
  "deleted": [ { "entity": "workout", "id": "...", "ownerId": "b2..." } ],
  "cursor": "eyJ2IjoxLCJvIjp7...",
  "hasMore": false,
  "reset": false
}
```

- `owners` is always present and always the full list: you, then every current friend, in every response, including empty ones. It's how the client learns about new friends and ex-friends. For a friend, `invited` is true if they accepted your invite or signed up with your code, and false if you accepted theirs or became friends before the server knew. Only version 8 gets it, and never on yourself. A response without `owners` is a server bug. The client discards it and treats it like a `500`.
- `profile` is your own profile if it changed since the cursor, else `null`. It's the only source for your `weightUnit` and `privateByDefault`. Friends' names come from `owners`.
- `people` names the author of every reaction and comment on the page, friend or not. Version 3 always gets the key, as an empty list when there are none, and the client treats a page without it like one without `owners`. Versions 1 and 2 never get it.
- `exerciseNotes` holds your own [notes on exercises](data-model.md#exercisenote). Version 5 always gets the key. Older versions never do.
- `exerciseSettings` holds [how you do an exercise](data-model.md#exercisesetting), only your own. Version 7 always gets the key. Older versions never do.
- `inboxMarks` holds [how far you've read your notifications](data-model.md#inboxmark), only your own. Version 8 always gets the key. Older versions never do.
- The top-level `reactions` list is only for versions 1 and 2. Version 3 gets reactions inside their workout, and this list is empty.
- Each entity list holds rows that changed since the cursor. Entries and sets have no `ownerId`, `workoutId`, `entryId` or `updatedAt` on the wire. Reactions and comments have an `ownerId`, their author. They're nested under their workout, and the workout's `updatedAt` covers them.
- `deleted` holds tombstones: `workout`, `routine`, `routineFolder`, `bodyWeight`. For a friend, a `workout` tombstone also means the workout went private. Custom exercises, exercise notes, exercise settings and inbox marks are never deleted. Entries, sets, reactions and comments never appear here because they travel inside their workout.
- `serverTime` is the server's clock. The client keeps `serverTime - deviceTime` as its clock offset and uses it anywhere it compares a server timestamp with now (the 3-hour training-now window).
- Clients ignore unknown top-level keys and unknown fields on any row, so newer servers can add them.

### Workouts travel whole

A workout is always sent complete: the workout row, all its live entries, all their live sets (for friends, only the visible ones), and its active reactions and comments. Any write to one of those bumps the workout's `rev`, so the workout shows up as changed.

When the client receives a workout, it **replaces** its local copy: it upserts the workout and everything in it, and deletes local entries, sets, reactions and comments of that workout that aren't in the response. The pending-op rules below decide what survives.

That's why nothing inside a workout needs its own tombstone in pull, and why the client never stitches children from different pages together. The cost is resending a whole workout when one set changes. A 30-set workout is about 8 KiB of JSON, under 2 KiB gzipped.

### Pending ops win locally

Inside the SQLite transaction that applies a page, before writing anything, the client reads from the outbox which row IDs have pending ops, which fields those ops set, and which rows have a pending delete. Reading it inside the transaction matters: a tap that commits between the read and the write would otherwise be overwritten. Then, for every row in the page, every entity:

1. **Pending delete:** don't write the row. It stays deleted locally. A pending delete on a workout or entry also skips everything nested under it in the page.
2. **Pending upserts:** write the server's value only into fields that no pending op sets. Keep the local value of the others. The server will apply the pending ops after this pull, so the local value is where the server is heading. An [inbox mark](data-model.md#inboxmark) is different: the later time wins, whichever side has it.
3. **Workout replacement** deletes a local entry, set, reaction or comment missing from the response unless it has a pending op, or `sync_error = 1`, or (for an entry) one of its sets is being kept. An op that [waits for a server update](../sync-protocol.md#a-server-older-than-the-app) doesn't count. A new row's own create never waits, so a row with only waiting ops did reach the server, and another device deleted it. A `reset` keeps such a row and its workout if the server, restored from a backup, no longer has that workout. If it has the workout without the row, the row goes, like everything else that synced after the backup.

Rows with `sync_error = 1` are never deleted by replacement or by a `reset`. They stay until the user deletes them.

### Visibility

| What | You get it if |
|---|---|
| Your rows | Always, every entity, deleted ones as tombstones |
| A friend's workout | It's not deleted or private. It contains only completed sets, and only entries with at least one completed set. The other side of a [split set](data-model.md#split-sets) comes without its weight and reps until it's logged. Both finished and in-progress workouts, including an in-progress one with no completed sets yet (it arrives with `entries: []`). |
| A friend's workout that was deleted or made private | As a tombstone in `deleted`, only if friends could see it before and it went away after you became friends |
| A friend's custom exercise | Only if a workout you can see has a completed set of it |
| A reaction or comment | If you can see the workout it's on, whoever wrote it |
| A friend's routines, folders, body weight, exercise notes, exercise settings, inbox marks, `weightUnit`, `privateByDefault` | Never |
| A friend's history from before you were friends | Yes, all of it that isn't private |
| Anything else from a non-friend | Never. This includes ex-friends and pending invites. |

Friends get in-progress workouts so that pull can rebuild everything the live channel shows. ARCHITECTURE.md said friends get finished workouts only. This is the one place the spec goes further, and it's deliberate.

The friends screen's row for a friend:

- **Training now** if the friend has a workout with `finishedAt: null` whose `updatedAt` is within 3 hours of now (corrected by the clock offset). If there are several, use the one with the latest `startedAt`. Show its latest completed set's exercise and the count of completed sets. With no completed sets yet, show "Just started".
- **Last workout** otherwise: the finished workout with the latest `startedAt`.

Planned sets are not shared (decision 2). A friend marking a set as not done makes it disappear from your copy on the next pull, because the whole workout is replaced.

### The cursor

The cursor is opaque to clients. Store it as a string and send it back. Inside, it's base64url JSON:

```json
{ "v": 1, "e": "0193c8a1-0000-7000-8000-000000000001", "o": { "<selfUserId>": 418, "<friendUserId>": 97 }, "s": { "<friendUserId>": 1797271200000 } }
```

`o` has one counter value per visible owner: your own `rev`, and `friend_rev` for each friend. The rest of this section says `rev` for both. `o[X] = R` means "this client has received every row of X's that it can see with `rev` ≤ R". `e` is the server's current `server_meta.epoch`. `s` is when each friendship began, in milliseconds, so a cursor from an earlier friendship can be told apart (see [friendship start](social.md#friendship-start)). The server doesn't sign it. A forged cursor can only ask for rows the user is allowed to see anyway.

The server runs the whole pull in one `REPEATABLE READ` read-only transaction, so every query sees the same snapshot:

1. Load the owner set: self plus current friends.
2. Drop cursor entries for owners not in the set. An owner missing from the cursor starts at 0.
3. Read `server_meta.epoch`, your own `sync_state.rev`, and `sync_state.friend_rev` for every friend. Call each owner's rev `tip[X]`.
4. If `cursor.e` doesn't match `server_meta.epoch`, or any `cursor[X]` is above `tip[X]` (the server was restored from a backup), answer as for an unparseable cursor below: start from no cursor and set `reset: true`. If a friend's `s` doesn't match the current friendship, version 3 starts that friend from 0, and versions 1 and 2 get `reset: true`.
5. Fast path: if `cursor[X] = tip[X]` for every owner, return `owners`, empty lists, the cursor from step 2, and `hasMore: false`.
6. Otherwise walk owners in order (self first, then friends by user ID), skipping owners already at their tip. For each, read [chunks](server.md#pull) of changed rows in `rev` order and advance `cursor[X]` after each chunk, until the owner reaches `tip[X]` or the page holds at least `limit` rows. A workout counts as 1 + its entries + its sets + its reactions and comments.
7. `hasMore` is true if any owner's cursor is still below its tip.

Tombstoned rows (a deleted workout, routine, folder or body weight) go only in `deleted`, never in the entity lists.

A chunk always ends on a `rev` boundary, and `cursor[X]` only ever moves to a `rev` whose rows were all included. A page can go over `limit` by one chunk.

Why there are no gaps: a push holds its owner's counter lock until commit. So if the snapshot can see `rev` N for an owner, it can see every row with `rev` ≤ N for that owner. Nothing can commit later with a lower rev.

A friend's hidden changes (routines, body weight, exercise notes, exercise settings, inbox marks, private workouts) don't move their `friend_rev`, so your pull stays on the fast path and you can't tell that anything happened.

If the server can't parse the cursor, or its `v` is unknown, it answers as if no cursor was sent and sets `"reset": true` on the first page.

### Applying a page

In one SQLite transaction:

1. If `reset` is true, delete every synced row except rows with pending ops or `sync_error = 1`, and the workouts and entries those rows belong to. Your own profile stays until the page's profile replaces it, so a field an older server leaves out keeps its value. Exercise notes stay if the page has no `exerciseNotes`, because that server doesn't know them. They lose their `updatedAt`, and a note without one also stays through a reset. Exercise settings do the same with `exerciseSettings`. Inbox marks always stay, without their `updatedAt`. They also lose it on the first page of any pull without a cursor, because a server restored while it was too old for them says no reset later.
2. Delete every local row whose owner isn't in `owners`, or is a friend whose `friendsSince` isn't the one stored. For a reaction or comment, the workout's owner counts, not the author. This is how unfriending clears data. Do it on every page.
3. Apply `deleted`: delete each row and its children locally, unless the row has pending ops. Ops that wait for [a newer server](../sync-protocol.md#a-server-older-than-the-app) don't count, and go with the row. Ignore unknown IDs.
4. Apply each list, workouts by replacement, with the [pending-op rules](#pending-ops-win-locally). On the last page with `exerciseNotes`, queue each note that still has no `updatedAt`, no pending op and no `sync_error`: a restored server lost it. If the server has the note, its text wins. The same goes for settings on the last page with `exerciseSettings`. For an inbox mark, first cut the phone's times to the page's `serverTime`, like the server does, then keep the later time of each field. If the phone's row had no `updatedAt` and one of its times is the later one, it stays without, also while an older op for it waits. The last page with `inboxMarks` queues each one that has no `updatedAt`, no pending op and no `sync_error`.
5. Save `cursor`, `owners`, `people` and the clock offset.

Then, if `hasMore`, fetch the next page.

If the transaction fails, nothing changed, and the next pull starts from the old cursor. Pages are safe to apply twice.

The local SQLite schema stores enum fields (`type`, `kind`, `source`, `prKinds`) as plain text with no `CHECK` constraint. A value the app doesn't know, from a friend on a newer app, is stored as-is and shown generically ("Set", "Exercise"). One odd row must never make a page fail, or the client would retry that page forever.

### First sync and full resync

A new install, a sign-in on a second device, or a `reset: true` all do the same thing: pull with no cursor until `hasMore` is false.

- The client shows a progress line ("Syncing 3,200 sets...") from a running count of rows applied. It doesn't know the total in advance.
- Logging works during first sync. New rows go to the outbox and are pushed at the start of the next cycle, after the first sync finishes. That's a few seconds.
- The client persists two flags in SQLite so they survive app restarts:
  - `firstSyncDone`: starts `false` on sign-in and becomes `true` in the transaction that applies the first pull page with `hasMore: false`. Hevy import stays disabled until it's `true`.
  - `pendingPrRecompute`: set `true` in the same transaction that applies the first page of a no-cursor or `reset: true` pull. Whenever a pull reaches `hasMore: false` with `pendingPrRecompute` set, `core` recomputes `prKinds` once over the user's own sets, appends patches for any set whose flags changed, and clears `pendingPrRecompute` in one transaction. Sets logged during first sync were judged against partial history, and this fixes them. It's the one time a pull triggers a recompute of records.
  - `finishTimesRepaired`: set once per install. The first pull to reach `hasMore: false` after an update or a sign-in gives your own app workouts that were left running their last set's time as `finishedAt`, appends those patches and sets the flag, in one transaction. Every phone works it out from the same sets, so two phones send the same time.
- On a new device, the server returns your data before your friends', because owners are walked self first.
- Two years of history for one user is about 400 workouts and 13,000 rows: 7 to 14 pages, a few hundred KiB gzipped in total.

## Conflicts

The rule: for each field of each row, the value is the one from the last applied operation that set it. "Last" means highest `rev`, and within one push, later in the array. A delete beats every write, before or after it. A row can't come back from a tombstone. The one exception is an [`inboxMark`](data-model.md#inboxmark), which keeps the later time of each field whatever the order.

The server doesn't detect conflicts or report them. Clients don't show conflict UI in month one.

### Where this gets it wrong

| Case | What happens | What the user sees |
|---|---|---|
| A device edits offline, another edits the same field online, the offline one syncs later | The offline edit wins, even though it's older | The older value comes back on every device after the next pull. Rare: needs two of your devices editing the same field. |
| Phone and watch edit the same set | Not a server conflict. The watch goes through the phone, so the phone applies both in the order they reach it. See [the watch race](live-and-watch.md#races-between-phone-and-watch). | The value from whichever reached the phone last. The watch then shows the phone's value. |
| One device deletes a workout, another logs sets into it offline | Delete wins. The offline sets are rejected with `deleted`. | "This workout was deleted on another device". The offline sets are gone. (Decision 3.) |
| Two devices add sets to one exercise offline | Both sets are kept. Their `position` values may collide. | Two "set 3"s, sorted by ID. The user can delete one. |
| Two devices start a workout offline | Two workouts | Both show in history |
| Two devices reorder exercises at once | Positions interleave | A valid but unexpected order |
| Two devices edit a routine | Whole `exercises` array, last save wins | One device's edit is lost |
| Two devices compute different `prKinds` | Last write wins | A PR badge may be wrong until that device's next recompute |
| A recompute or late edit touches an old in-progress workout | Its `updatedAt` moves, so friends see "training now" for up to 3 hours | A stale live row. Rare: needs an unfinished workout left from two devices. |

All of these need one person editing the same thing on two devices at the same time, which the month-one scope makes rare. The fix, when we need it, is per-field revisions and a merge rule per field. Left for later.

## Friendships and invites

These are plain REST calls, not outbox ops. They need a connection, which is fine because adding a friend is rare and happens online.

### Create an invite

`POST /v1/invites` returns `201`:

```json
{ "token": "k3Jd9...", "url": "https://lite.example.com/i/k3Jd9...", "expiresAt": "2026-12-22T09:00:00.000Z" }
```

The token is 32 random bytes, base64url. The server stores only its SHA-256. The URL's page on the server redirects to `lite://invite?server=<origin>&token=<token>`, which opens the app.

### See who made an invite

`GET /v1/invites/{token}` returns `200` and changes nothing. The app calls it to name the inviter on the accept screen and under a link pasted into the Add friend sheet:

```json
{ "inviter": { "userId": "a1...", "displayName": "Sam" } }
```

It needs a session, like accept. Anyone signed in who has the link can see the inviter's name, which is fine because they already have the link. Errors match accept: `404 invite_not_found` for an unknown token, `410 invite_expired` past `expiresAt` or when someone else already used it. The user who accepted it still gets `200`. If the call fails, the app shows the invite without a name and still lets you accept.

### Accept an invite

`POST /v1/invites/{token}/accept` returns `200`:

```json
{ "friend": { "userId": "b2...", "displayName": "Ria" } }
```

| Error | When |
|---|---|
| `404 invite_not_found` | Unknown token |
| `410 invite_expired` | Past `expiresAt`, or already used by someone else |
| `409 already_friends` | Already friends with the inviter by another route |
| `400 self_invite` | You created it |

In one `READ COMMITTED` transaction, in this order:

1. Look up the invite. Unknown is `404`, past `expiresAt` is `410`, created by the caller is `400 self_invite`.
2. If `accepted_by` is the caller, answer `200` with the friend and write nothing. That's a retry after a lost response.
3. `UPDATE invites SET accepted_by = $caller, accepted_at = now() WHERE token_hash = $h AND accepted_by IS NULL`. If it updates no row, read the invite again. Because the transaction is `READ COMMITTED`, the read sees the committed `accepted_by`: if it's the caller, a parallel retry won, so answer `200` with the friend and write nothing; anyone else means `410`.
4. Create both users' `sync_state` rows if missing (`INSERT ... ON CONFLICT DO NOTHING`) and lock them in user ID order. This serializes two people accepting each other's invites at the same moment.
5. If they're already friends, `409 already_friends` (the transaction rolls back, so the invite stays unused).
6. Insert both friendship rows, each with the friend's current `friend_rev` as `since_rev`, and bump each user's `rev` once. `friend_rev` doesn't move, or other friends would see that something happened. Every operation that touches more than one existing user's counters locks in user ID order. Registering with a server invite is the one exception, because the new user's row didn't exist before that transaction.

After commit, the server sends a live `changed` to both. Each pulls, sees the other in `owners` with no cursor entry, and gets their whole visible history.

### Registering with a server invite

A server invite code (`POST /v1/server-invites`, accounts PR) lets someone create an account. If a user made the code with "Add as friend" on, `POST /v1/register` also makes the new user and that user friends, so a new person needs one code, not a code and a friend link. Codes made with `lite-server admin invite` have no creator and give no friendship. Neither does a code made with `{"addFriend": false}`, a code whose creator's account is gone, or a creator who already has 200 friends (`MaxFriends`). Registration still succeeds in all four cases.

The server stores the choice with the code (`server_invites.befriend`), so nothing the new user sends can change it. Without `addFriend` in the body, which is how apps up to 1.6.0 ask, the code makes friends. The reply repeats `addFriend`. Servers up to 0.5.3 ignore the field, always make friends and don't repeat it, so an app that asked for `false` and doesn't get `false` back must not hand the code out. Those servers also can't redeem a `false` code after a rollback. Its hash is stored in a form they don't look up, so they answer `invalid_invite` instead of making friends.

When the code gives a friendship, it is part of the register transaction:

1. Lock the creator's `sync_state` row and the invite row, in that order, in the statement that checks the code. No other path locks an invite and then a `sync_state` row. The new user's rows aren't visible to anyone else yet, so the creator's row is the only `sync_state` lock taken. That's why this step doesn't need the user ID order from step 6 of an accept.
2. After inserting the user and their `sync_state` row (`rev = 1`), one statement checks the creator's friend count, inserts both friendship rows, and bumps each user's `rev` once, the same writes as step 6 of an accept. The new user ends at `rev = 2`.
3. A failure anywhere rolls all of it back, and the code stays unused.

After commit, if they became friends, the server sends a live `changed` to both users, as for an accept. The new user has no socket yet, so in practice it nudges the creator, whose next pull shows the new friend in `owners`. The new user's first pull already lists the creator, with `friendsSince` set, and brings their visible history.

A friend invite between the two afterwards gets `409 already_friends`. Without a friendship, the new user stays at `rev = 1`, the creator gets no nudge, neither sees the other, and a friend invite between them works as usual. The register response doesn't change.

### Unfriend

`DELETE /v1/friends/{userId}` returns `204`, or `404 not_friends`.

In one transaction, the server:

1. Deletes both friendship rows.
2. Creates both `sync_state` rows if missing, locks them in user ID order, and takes the next `rev` for each, once.
3. Sets `removed: true` on every reaction and deletes every comment either user left on the other's workouts, and bumps those workouts so everyone who still sees them gets a copy without. See [unfriending](social.md#unfriending).

After commit, it drops the pair from the live hub's friend cache and sends `changed` to both users, and to the remaining friends of anyone whose visible workouts lost something.

What disappears, and when:

- **On the ex-friend's devices,** everything you own: workouts with every reaction and comment on them, custom exercises, your name. The reactions and comments you left on their workouts go too. It goes on their next pull, because you're no longer in `owners`. Their live socket stops getting your updates at once.
- **On your devices,** the same for them, at your next pull.
- **On your other devices,** the same as on this one, when each next pulls.
- **On your remaining friends' devices,** what the ex-friend left on your workouts.

What can't be enforced: a device that's offline keeps the data until it next syncs, and a device that never syncs again keeps it forever. Screenshots exist. It's a friends-only app, so this is acceptable. The spec only promises that the server never sends their data again.

If you become friends again, the cursor has no entry for them, so you get their full history again. Old reactions and comments stay removed.

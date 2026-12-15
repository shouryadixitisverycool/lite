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
| `entity` | `profile`, `workout`, `exerciseEntry`, `set`, `routine`, `routineFolder`, `customExercise`, `bodyWeight`, `reaction` |
| `id` | The row's ID |
| `kind` | `upsert` or `delete` |
| `fields` | For `upsert`, the fields to set. Omitted for `delete`. |

`upsert` creates the row if the ID is new and patches it otherwise. `delete` turns the row into a tombstone. Deleting an ID the server has never seen is `applied` and writes nothing. That only happens when the row's create was rejected, because the outbox sends a create before any delete of the same row.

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
  lane       INTEGER NOT NULL DEFAULT 0,        -- 0 normal, 1 import
  entity     TEXT NOT NULL,
  row_id     TEXT NOT NULL,
  kind       TEXT NOT NULL,                     -- 'upsert' | 'delete'
  fields     TEXT,                              -- JSON object, NULL for delete
  created_at INTEGER NOT NULL,                  -- device ms, for debugging
  attempts   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX outbox_lane_seq ON outbox (lane, seq);
CREATE INDEX outbox_row ON outbox (row_id);
```

Rules for `core`:

1. Every local change writes the row and appends its operation in **one SQLite transaction**. Never one without the other.
2. The op's `fields` holds only the fields that change. Creating a set includes all its required fields.
3. Changes that happen together go in one transaction, with one op per row. Finishing a workout is one op on the workout plus one delete per incomplete set (open question 11).
4. Never reorder, merge or edit pending ops in month one. Send them in `seq` order. A UI that changes a value many times (a stepper) writes once when the user commits the value, not on every tick.
5. Lane 1 is for Hevy imports only. See [import.md](import.md) for when an op goes to lane 1.

## Push

`POST /v1/sync/push`

```json
{
  "ops": [ { "opId": "...", "entity": "workout", "id": "...", "kind": "upsert", "fields": { ... } } ]
}
```

### Batching

The sync client takes ops from the head of the outbox: all of lane 0 in `seq` order first, and lane 1 only when lane 0 is empty. It stops at 200 ops or about 256 KiB of JSON, whichever comes first. One push is in flight per device at a time.

### What the server does

1. Check auth and `X-Lite-Protocol`. Reject the whole request if either fails.
2. Begin a transaction. Lock the user's counter: `UPDATE sync_state SET rev = rev + 1 WHERE user_id = $1 RETURNING rev`. Every row written by this push gets that `rev`. The row lock serializes pushes from one user's devices, so their `rev` order is their commit order.
3. For each op, in array order:
   1. Look up `(user_id, op_id)` in `applied_ops`. If found, return the stored result with status `duplicate`, and skip the rest. This makes retries safe, including retries of rejected ops.
   2. Validate (below). On failure, record and return `rejected` with a code.
   3. Write. For `upsert`, insert or update only the listed columns, and set `rev` and `updated_at`. For a child row (`exerciseEntry`, `set`), also set the parent workout's `rev` and `updated_at`, so pull sees the workout as changed. For `delete`, mark the row deleted, cascade to children, and bump the workout.
   4. Record `(user_id, op_id, status, code, rev)` in `applied_ops`.
4. Commit. Then notify the live hub (see [live-and-watch.md](live-and-watch.md)).

A rejected op writes nothing and doesn't stop the batch. Ops after it still apply. If the transaction fails as a whole (database error, timeout), the server answers `503` and nothing in the batch was applied, so the client retries the same batch.

Validation, in order. The first failure gives the code:

| Code | When |
|---|---|
| `invalid` | Unknown entity or field, wrong type, out of range, missing required field on create, changing an immutable field, parent mismatch (set's `workoutId` doesn't match its entry's) |
| `forbidden` | The row exists and belongs to another user. A parent (`workoutId`, `entryId`) belongs to another user. A reaction to a non-friend. |
| `deleted` | The row is a tombstone, or its parent workout or entry is |
| `not_found` | A patch (no required fields) for a row the server has never seen, or a parent that doesn't exist |
| `too_large` | `fields` over 16 KiB |

### Response

`200`, with one result per op in the same order:

```json
{
  "rev": 418,
  "results": [
    { "opId": "...", "status": "applied" },
    { "opId": "...", "status": "duplicate" },
    { "opId": "...", "status": "rejected", "code": "deleted", "message": "workout 0193... is deleted",
      "current": null }
  ]
}
```

`current` is only on rejections. It's the server's copy of the row as it would appear in pull, or `null` if the server has no live row. It's always `null` for `forbidden`, so a rejection never leaks another user's data. For a `set` or `exerciseEntry`, `current` is the whole parent workout, since that's the unit pull uses.

### Handling the response

In one SQLite transaction, the client deletes every outbox row whose op came back `applied`, `duplicate` or `rejected`. Then it handles rejections.

### Rejected operations

A rejection means the device's copy of the row is wrong. The client makes its copy match the server and tells the user only when they lose something they'd notice.

| Code | Client does |
|---|---|
| `deleted` | Delete the local row and its children. Also drop any pending outbox ops for those rows. If the user is looking at the workout, show "This workout was deleted on another device". |
| `invalid`, `forbidden`, `not_found`, `too_large` | This is a bug. If `current` is not null, replace the local row (or workout) with it. If it is null, keep the local row so no data is lost, mark it `sync_error = 1`, and add a line to the `sync_errors` table with the code and message. Settings shows "N changes couldn't sync" with the details, so someone can file a bug. |

A rejected op is never retried. It would get the same answer.

## Pull

`GET /v1/sync/pull?cursor=<opaque>&limit=1000`

Leave out `cursor` for a first sync. The client always pushes before it pulls, and keeps pulling while `hasMore` is true.

### Response

```json
{
  "owners": [
    { "userId": "a1...", "self": true,  "displayName": "Sam", "weightUnit": "kg", "friendsSince": null },
    { "userId": "b2...", "self": false, "displayName": "Ria", "friendsSince": "2026-12-14T18:00:00.000Z" }
  ],
  "workouts": [
    {
      "id": "...", "ownerId": "b2...", "updatedAt": "...",
      "title": "Push", "notes": null, "startedAt": "...", "finishedAt": "...",
      "routineId": null, "source": "app",
      "entries": [
        { "id": "...", "exerciseId": "...", "position": 0, "supersetGroup": null, "restSeconds": 120, "notes": null,
          "sets": [ { "id": "...", "position": 0, "type": "normal", "weightG": 100000, "reps": 5,
                      "durationS": null, "distanceM": null, "rpe": 8, "completedAt": "...", "prKinds": ["weight"] } ] }
      ]
    }
  ],
  "customExercises": [ ... ],
  "routines": [ ... ],
  "routineFolders": [ ... ],
  "bodyWeights": [ ... ],
  "reactions": [ ... ],
  "profile": null,
  "deleted": [ { "entity": "workout", "id": "...", "ownerId": "b2..." } ],
  "cursor": "eyJ2IjoxLCJvIjp7...",
  "hasMore": false,
  "reset": false
}
```

- `owners` is always the full list: you, then every current friend. It's how the client learns about new friends and ex-friends.
- Each list holds rows that changed since the cursor. Entries and sets have no `ownerId` or `workoutId` on the wire. They're nested under their workout.
- `profile` is your own profile if it changed, else `null`. Friends' names come from `owners`.
- `deleted` holds tombstones: `workout`, `routine`, `routineFolder`, `bodyWeight`. Custom exercises and reactions are never deleted. Entries and sets never appear here because they travel inside their workout.
- Unknown keys are ignored, so newer servers can add entity lists.

### Workouts travel whole

A workout is always sent complete: the workout row, all its live entries, and all their live sets. Any write to an entry or set bumps the workout's `rev`, so the workout shows up as changed.

When the client receives a workout, it **replaces** its local copy:

1. Upsert the workout, each entry and each set.
2. Delete local entries and sets of that workout that aren't in the response, unless they have a pending outbox op (a local create the server hasn't seen yet).
3. For any row with pending outbox ops, keep the local value of every field those ops set. The server will apply them after this pull, so the local value is where the server is heading.

That's why entries and sets don't need their own tombstones, and why the client never has to stitch children from different pages together. The cost is resending a whole workout when one set changes. A 30-set workout is about 8 KiB of JSON, under 2 KiB gzipped.

Rule 3 applies to every entity, not just workouts. Without it, a pull that lands between a local edit and its push would show the old value for a moment.

### Visibility

| What | You get it if |
|---|---|
| Your rows | Always, every entity, deleted ones as tombstones |
| A friend's workout | It's not deleted. It contains only completed sets, and only entries with at least one completed set. Both finished and in-progress workouts. |
| A friend's deleted workout | As a tombstone in `deleted` |
| A friend's custom exercises | Always |
| A friend's reaction | Only if it's on your workout |
| A friend's routines, folders, body weight, `weightUnit` | Never |
| A friend's history from before you were friends | Yes, all of it |
| Anything from a non-friend | Never. This includes ex-friends and pending invites. |

Friends get in-progress workouts with completed sets so that pull can rebuild everything the live channel shows. The friends screen's "training now" row comes from local data: a friend's workout with `finishedAt: null` and `updatedAt` within the last 3 hours. ARCHITECTURE.md said friends get finished workouts only. This is the one place the spec goes further, and it's deliberate.

Planned sets are not shared (open question 2). A friend marking a set as not done makes it disappear from your copy on the next pull, because the whole workout is replaced.

### The cursor

The cursor is opaque to clients. Store it as a string and send it back. Inside, it's base64url JSON:

```json
{ "v": 1, "o": { "<selfUserId>": 418, "<friendUserId>": 97 } }
```

One `rev` per visible owner, meaning "I've seen everything of this owner's up to this rev". The server doesn't sign it. A forged cursor can only ask for rows the user is allowed to see anyway.

Server algorithm, in one `REPEATABLE READ` read-only transaction so every query sees the same snapshot:

1. Load the owner set: self plus current friends.
2. Drop cursor entries for owners not in the set. An owner missing from the cursor starts at 0.
3. Fast path: read `rev` from `sync_state` for every owner. If every one equals its cursor value, return empty lists with the same cursor.
4. For each owner, in order (self first, then friends by user ID), read changed rows with `rev > cursor[owner]` from each entity table, ordered by `rev`, applying visibility. Stop adding rows once the page holds `limit` rows. Never split one `rev` across pages: finish the current `rev` even if that passes `limit`. A workout with its entries and sets counts as 1 + entries + sets rows.
5. For an owner the page covered fully, set `cursor[owner]` to that owner's `sync_state.rev` from step 3. For an owner the page stopped in, set it to the last `rev` it included. Untouched owners keep their old value.
6. `hasMore` is true if any owner was cut off.

Why this has no gaps: a push holds its owner's counter lock until commit. So if the snapshot can see `rev` N for an owner, it can see every row with `rev` ≤ N for that owner. Nothing can commit later with a lower rev.

A friend's private changes (routines, body weight) bump their `rev` but return no rows. The cursor still moves to their `sync_state.rev`, so the next pull doesn't scan them again.

If the server can't parse the cursor, or its `v` is unknown, it answers as if no cursor was sent and sets `"reset": true`. The client then deletes all synced data except rows with pending outbox ops (see below), and applies the pages it gets.

### Applying a page

In one SQLite transaction:

1. Delete every local row whose owner isn't in `owners`. This is how unfriending clears data. Do this on every page.
2. Apply `deleted`: delete each row and its children locally. Ignore unknown IDs.
3. Apply each list. Workouts by replacement (above), other rows by upsert with the pending-ops rule.
4. Save `cursor` and the `owners` list.

Then, if `hasMore`, fetch the next page.

If the transaction fails, nothing changed, and the next pull starts from the old cursor. Pages are safe to apply twice.

### First sync and full resync

A new install, a sign-in on a second device, or a `reset: true` all do the same thing: pull with no cursor until `hasMore` is false.

- The client shows a progress line ("Syncing 3,200 sets...") from a running count of rows applied. It doesn't know the total in advance.
- Logging works during first sync. New rows go to the outbox, and the client pushes between pages like any other time.
- On a new device, the server returns your data before your friends', because owners are walked self first.
- Two years of history for one user is about 400 workouts and 13,000 rows: 7 to 14 pages, a few hundred KiB gzipped in total.

## Conflicts

The rule: for each field of each row, the value is the one from the last applied operation that set it. "Last" means highest `rev`, and within one push, later in the array. A delete beats every write, before or after it. A row can't come back from a tombstone.

The server doesn't detect conflicts or report them. Clients don't show conflict UI in month one.

### Where this gets it wrong

| Case | What happens | What the user sees |
|---|---|---|
| A device edits offline, another edits the same field online, the offline one syncs later | The offline edit wins, even though it's older | The older value comes back on every device after the next pull. Rare: needs two of your devices editing the same field. |
| Phone and watch edit the same set | Not a server conflict. The watch goes through the phone, so the phone applies both in the order they reach it. See [the watch race](live-and-watch.md#races-between-phone-and-watch). | The value from whichever reached the phone last. The watch then shows the phone's value. |
| One device deletes a workout, another logs sets into it offline | Delete wins. The offline sets are rejected with `deleted`. | "This workout was deleted on another device". The offline sets are gone. (Open question 3.) |
| Two devices add sets to one exercise offline | Both sets are kept. Their `position` values may collide. | Two "set 3"s, sorted by ID. The user can delete one. |
| Two devices start a workout offline | Two workouts | Both show in history |
| Two devices reorder exercises at once | Positions interleave | A valid but unexpected order |
| Two devices edit a routine | Whole `exercises` array, last save wins | One device's edit is lost |
| Two devices compute different `prKinds` | Last write wins. Each `core` recomputes after pull, so it settles. | A PR badge may flicker once |

All of these need one person editing the same thing on two devices at the same time, which the month-one scope makes rare. The fix, when we need it, is per-field revisions and a merge rule per field. Left for later.

## Friendships and invites

These are plain REST calls, not outbox ops. They need a connection, which is fine because adding a friend is rare and happens online.

### Create an invite

`POST /v1/invites` returns `201`:

```json
{ "token": "k3Jd9...", "url": "https://lite.example.com/i/k3Jd9...", "expiresAt": "2026-12-22T09:00:00.000Z" }
```

The token is 32 random bytes, base64url. The server stores only its SHA-256. The URL's page on the server redirects to `lite://invite?server=<origin>&token=<token>`, which opens the app.

### Accept an invite

`POST /v1/invites/{token}/accept` returns `200`:

```json
{ "friend": { "userId": "b2...", "displayName": "Ria" } }
```

| Error | When |
|---|---|
| `404 invite_not_found` | Unknown token |
| `410 invite_expired` | Past `expiresAt`, or already used |
| `409 already_friends` | |
| `400 self_invite` | You created it |

On success the server writes both friendship rows, marks the invite used, bumps both users' `sync_state.rev`, and sends a live `changed` to both. Each pulls, sees the other in `owners` with no cursor entry, and gets their whole visible history.

### Unfriend

`DELETE /v1/friends/{userId}` returns `204`, or `404 not_friends`.

In one transaction, the server:

1. Deletes both friendship rows.
2. Sets `removed: true` on every reaction either user made on the other's workouts, bumping the reactor's `rev` (locking the two counters in user ID order to avoid deadlocks).
3. Bumps both users' `rev`.

After commit, it drops the pair from the live hub's friend cache and sends `changed` to both users.

What disappears, and when:

- **On the ex-friend's devices,** everything you own: workouts, sets, custom exercises, reactions you gave them, your name. It goes on their next pull, because you're no longer in `owners`. Their live socket stops getting your updates at once.
- **On your devices,** the same for them, at your next pull.
- **On your other devices,** your reactions on their workouts come back as `removed: true`.

What can't be enforced: a device that's offline keeps the data until it next syncs, and a device that never syncs again keeps it forever. Screenshots exist. It's a friends-only app, so this is acceptable. The spec only promises that the server never sends their data again.

If you become friends again, the cursor has no entry for them, so you get their full history again. Old reactions stay removed. Tap again to react.

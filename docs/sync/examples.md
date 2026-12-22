# Worked examples

Part of the [sync protocol](../sync-protocol.md). IDs are shortened to names like `w1` or `s3`. Real ones are UUIDs. Users: Sam (`sam`), with a phone and a watch, and Ria (`ria`), Sam's friend.

## 1. Logging a full workout offline, then syncing

Sam is in a basement gym with no signal.

**Start the workout.** `core` writes the workout and appends one op, in one SQLite transaction:

| seq | opId | entity | id | kind | fields |
|---|---|---|---|---|---|
| 1 | o1 | workout | w1 | upsert | `{"title":"Push","startedAt":"…09:00:00.000Z","source":"app"}` |

**Add bench press with three planned sets.** One transaction, four ops:

| seq | opId | entity | id | fields |
|---|---|---|---|---|
| 2 | o2 | exerciseEntry | e1 | `{"workoutId":"w1","exerciseId":"bench","position":0,"restSeconds":120}` |
| 3 | o3 | set | s1 | `{"workoutId":"w1","entryId":"e1","position":0,"type":"normal","weightG":100000,"reps":5}` |
| 4 | o4 | set | s2 | same with `position: 1` |
| 5 | o5 | set | s3 | same with `position: 2` |

**Complete each set.** One op each. The second set was hard, so Sam drops a rep:

| seq | opId | entity | id | fields |
|---|---|---|---|---|
| 6 | o6 | set | s1 | `{"completedAt":"…09:05:00.000Z","prKinds":[]}` |
| 7 | o7 | set | s2 | `{"completedAt":"…09:08:10.000Z","reps":4,"prKinds":[]}` |
| 8 | o8 | set | s3 | `{"completedAt":"…09:11:30.000Z","prKinds":[]}` |

**Finish.** One op: `o9 workout w1 {"finishedAt":"…09:40:00.000Z"}`. The full workout (six exercises, 24 sets) ends with about 60 ops. Each sync attempt fails with a network error and backs off.

**Signal returns** in the car park. The network change triggers an immediate sync. The client takes 60 ops, under the 200 limit, in one push:

```http
POST /v1/sync/push
Authorization: Bearer …
X-Lite-Protocol: 3
Content-Type: application/json

{"ops":[{"opId":"o1","entity":"workout","id":"w1","kind":"upsert","fields":{"title":"Push",…}}, … ]}
```

The server locks Sam's counter (417 → 418), applies all 60 ops in order, stamps `rev = 418` on `w1`, and records each op in `applied_ops`:

```json
{"rev":418,"results":[{"opId":"o1","status":"applied"}, … ]}
```

The client deletes outbox rows 1 to 60. The server sends `changed {owner: sam}` to Ria's socket if Ria has the app open.

**The response is lost.** Say the phone loses signal after the server committed but before the response arrived. The client sends the same 60 ops again. The server finds all 60 `opId`s in `applied_ops` and answers `duplicate` for each, writing nothing. The client deletes the outbox rows. No set is doubled.

**Pull.** After the push, the client pulls with its cursor `{sam: 410, ria: 95}`. Sam's own number is Sam's `rev`, and `ria` is Ria's `friend_rev`. Sam's `sync_state.rev` is 418, past the cursor, so the fast path doesn't apply. The server returns `w1` whole (Sam's own data comes back, which is harmless) and sets `cursor.sam = 418`.

## 2. A set done on the watch while the phone is offline

Sam's phone has no internet. The watch is connected over Bluetooth. The phone's state item lists `upcoming` starting at set `s4`, 100 kg × 5, then `s5`.

1. Sam taps "set done" on the watch. The watch writes:

   ```
   /lite/v1/cmd/m1
   {"v":1,"msgId":"m1","t":"setDone","workoutId":"w1","setId":"s4","completedAt":"…09:14:30.512Z"}
   ```

   It shows `s5` as current and starts the rest timer itself from `s4`'s `restSeconds`.

2. The phone's listener gets the data item. In one SQLite transaction, JS checks `watch_inbox` for `m1` (not there), calls the same `core.completeSet(s4, {completedAt})` the phone button uses, which writes `s4` and appends `o10 set s4 {"completedAt":"…09:14:30.512Z","prKinds":["weight"]}` to the outbox, and inserts `m1` into `watch_inbox`.

3. After commit, the phone first rewrites `/lite/v1/state` with `upcoming` starting at `s5`, `lastPr.setId = s4`, and `handled` ending in `{"msgId":"m1","ok":true}`, then deletes `/lite/v1/cmd/m1`. The watch sees `m1` in `handled` and drops it from its pending list. It buzzes for the PR.

4. The push of `o10` fails (no internet) and backs off. When the phone is online again, `o10` goes out like any op.

**If Bluetooth drops before step 2:** the data item waits in the Data Layer. The watch keeps showing its pending overlay. When the phone reconnects, step 2 runs.

**If the phone app crashes between step 2's commit and deleting the data item:** on restart the module lists `/lite/v1/cmd/*`, finds `m1`, and JS sees `m1` in `watch_inbox`. It rewrites the state with the stored result, then deletes the data item. No second op is created.

## 3. A friend opens the friends screen mid-workout

Sam is on set 3 of a workout. Ria opens the app.

1. Ria's app opens the live socket. The server sends `{"t":"hello","v":3}`.
2. Ria's app pulls with cursor `{ria: 300, sam: 380}`. Sam's `friend_rev` is 392, lower than Sam's `rev` because routine edits and body weight don't move it. The server reads Sam's workouts with `friend_rev > 380` and finds `w2` (in progress, `friend_rev` 392). It returns `w2` with only its completed sets: one entry, two sets. Set 3 is planned, so it's left out. Cursor becomes `{ria: 300, sam: 392}`.
3. The friends screen reads SQLite: Sam's `w2` has `finishedAt: null` and `updatedAt` a minute ago, so Sam's row shows "Training now", with "Bench Press (Barbell)" from Sam's latest completed set and "2 sets".
4. Sam completes set 3. Sam's phone pushes `o14` (`rev` 423, `friend_rev` 393). The server sends `{"t":"changed","owner":"sam"}` to Ria's socket.
5. Ria's app pulls at once, since no cycle is running. It gets `w2` again, now with three sets, and replaces its copy. Ria's row says "3 sets". On loopback the set reaches Ria's SQLite about 16 ms after Sam's push starts. On a phone it's roughly one push round trip plus one pull round trip.

   If Dan also pushes while that pull is in flight, his `changed` waits. When the pull ends, Ria's app waits 75 ms more, then runs one follow-up pull that covers Dan and anything else that arrived in the meantime.
6. Ria puts the phone away. The socket closes. Sam finishes. The next time Ria opens the app, the `hello` pull brings `w2` with `finishedAt` set, and Sam's row changes to "Last workout".

## 4. Unfriending

Ria unfriends Sam.

1. Ria's app sends `DELETE /v1/friends/sam`.
2. In one transaction, the server deletes both friendship rows. Sam had reacted to one of Ria's PRs in workout `w7` (reaction `r1`) and commented on it (`c1`), so the server sets `r1.removed = true`, deletes `c1`, and gives `w7` Ria's next `rev` and `friend_rev`. It bumps both users' `rev`. It answers `204`.
3. After commit, the hub removes the pair from its friend cache and sends `changed` to both users' sockets, and `changed {owner: ria}` to Ria's other friends.
4. Ria's app pulls. `owners` is just Ria. In the same transaction that applies the page, Ria's app deletes every local row whose owner is Sam: Sam's workouts with everything on them, and Sam's custom exercises. `w7` arrives again without `r1` and `c1`, so they go too. Ria's friends screen no longer has Sam's row. The cursor the server returns has no `sam` entry.
5. Sam's app pulls. `owners` is just Sam. Sam's app deletes everything Ria owns, including `w7` with `r1` and `c1` on it. Dan is still Ria's friend, and gets `w7` without them on the next pull.
6. Sam's tablet was off during all this. It still shows Ria's workouts until it's turned on and pulls. Its live socket is closed, and the server will never send it Ria's data again.

## 5. Installing on a second device

Sam signs in on a new phone. The accounts flow gives it a token with a new `deviceId`.

1. The app has no cursor. It pulls with no `cursor` and `limit=1000`.
2. Page 1: `owners` is Sam and Ria. Sam's rows come first: Sam's profile, custom exercises, routines and folders, body weight, and Sam's oldest workouts in `rev` order, whole, until the page holds about 1,000 rows. The server reads in chunks of 20 workouts and never cuts a `rev` in half. `hasMore: true`. Cursor: `{sam: 140}`. Ria has no entry yet, so Ria starts from 0.
3. The app applies the page in one transaction, sets `pendingPrRecompute = true`, and shows "Syncing… 1,012 rows". It pulls again with the new cursor.
4. Pages 2 to 8 finish Sam's history, then Ria's visible workouts and custom exercises. The last page has `hasMore: false` and cursor `{sam: 423, ria: 288}`. The transaction sets `firstSyncDone = true`.
5. Sam starts logging on the new phone during page 4. The new rows go to the outbox with provisional `prKinds` judged against partial history. The remaining pages can't overwrite them (the pending-op rules). When page 8 ends with `hasMore: false` and `pendingPrRecompute` set, `core` recomputes `prKinds` once over Sam's own sets, appends patches for any set whose flags changed, and clears `pendingPrRecompute`. The next sync cycle pushes both the new sets and any PR patches a few seconds later.
6. The new phone opens its live socket and from now on gets `changed` like the first phone.

If the app is killed during page 5, both the page-4 cursor and `pendingPrRecompute` are saved in SQLite, so the next launch continues from page 5 and still runs the recompute after page 8.

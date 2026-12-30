# Live channel and watch relay

Part of the [sync protocol](../sync-protocol.md).

## Live channel

The live channel is a nudge. It tells a client that something it can see has changed, and the client pulls. It never carries workout data.

That keeps one code path for data. Everything the friends screen shows, live or not, comes from SQLite, filled by pull. Missing a message costs nothing, because the next pull (on reconnect, on foreground, after a push) catches up. The cost is one pull per update, about 2 KiB gzipped for an in-progress workout, which is fine for a friend group.

### Connecting

`GET /v1/live` with `Upgrade: websocket`, plus the usual `Authorization` and `X-Lite-Protocol` headers. React Native's `WebSocket` accepts headers in its third constructor argument on both platforms.

The client opens the socket when the app comes to the foreground and may close it when the app goes to the background. One socket per app. Closing the socket doesn't stop the [sync loop](push-pull.md#the-sync-loop): on Android it keeps pushing and pulling while the workout foreground service is up, so sets logged with the phone in a pocket still reach friends.

### Messages

All messages are JSON text frames from server to client. The client sends nothing but pong frames.

```json
{ "t": "hello", "v": 5 }
```

Sent once after connect. The client pulls when it gets this, because it may have missed changes while disconnected.

```json
{ "t": "changed", "owner": "b2..." }
```

Something of `owner`'s changed, and you can see it. `owner` is yourself (a change from your other device) or a friend. The client pulls. The server sends this after:

- a push from `owner` commits. Sent to `owner`'s own sockets, except the socket of the device that pushed (matched by `deviceId`). `owner`'s friends get it only if the push changed something friends can see, or `owner`'s display name.
- someone reacts to or comments on `owner`'s workout, or takes that back. Sent to `owner`'s sockets, and to `owner`'s friends if the workout is visible to them. `owner` is the workout's owner, and the message never says who wrote it.
- an unfriending removes reactions or comments from `owner`'s visible workouts. Sent to `owner`'s remaining friends.
- an invite is accepted, someone becomes your friend by registering with your server invite code (see [registering with a server invite](push-pull.md#registering-with-a-server-invite)), or a friendship ends. Sent to both users.

A friend who edits a routine or trains in a [private workout](social.md#private-workouts) doesn't wake you, because the message alone would tell you they did something. The push already knows whether it moved `friend_rev`, so this costs no query. All of an owner's friends see the same things, so there is nothing to check per recipient.

The server coalesces per owner per socket. The first `changed` after a quiet second goes out as soon as the push commits, with no delay (about 0.1 ms from commit to the frame on loopback). Further changes for that owner inside the next second are held and sent as one `changed` when the second ends, so the last change is never lost. So: at most one `changed` per owner per socket per second, leading edge first. Clients must not care how many arrive.

```json
{ "t": "ping" }
```

A keepalive, sent with every WebSocket ping frame (every 30 s). The client notes that the socket is alive, and that the server can be reached (see [retries](../sync-protocol.md#retries-and-backoff)). It exists because React Native's `WebSocket` and the browser API answer ping frames without telling JS, so a client that only counts what it can see would think an idle socket was dead. Clients that don't know `ping` ignore it like any unknown type, so it needs no protocol bump.

Unknown `t` values are ignored, so the server can add message types.

### Client rules

- On `hello` or `changed`, mark the [sync loop](push-pull.md#the-sync-loop) dirty at once if no live-triggered cycle is running and its quiet window is closed. Don't wait for more messages first: the first nudge after a quiet spell is the one a user is waiting on.
- Messages that arrive while that cycle runs, or within 75 ms after it ends, join one follow-up. When the 75 ms window closes, mark the loop dirty once more if anything arrived. The follow-up gets its own window too, so a steady stream of messages turns into one cycle at a time, and each cycle covers everything that came in before it started.
- The sync loop still runs one cycle at a time. A message never starts a pull while another is in flight, and the last message before a quiet spell always gets a pull that starts after it arrived.
- If the sync loop is backing off when a message arrives, `hello` cuts the backoff short. It runs the loop at once if no live message has cut this failure streak short yet. After that it waits out a gap that doubles each time. `changed` runs the loop at once too, but only if no live message has cut the streak short yet and the failure got no HTTP response. Otherwise the loop stays dirty and the retry pulls. The [retry rules](../sync-protocol.md#retries-and-backoff) give the reasons. The window starts right away either way, so messages during the backoff still turn into at most one more nudge.
- `ping`, unknown types and ping frames don't nudge. They tell the sync loop the server can be reached, which cuts a backoff short under the same rule as `changed`.
- 75 ms comes from a one-off measurement. The script isn't in the repo. Three friends pushed in the same 150 ms, with a 40 ms round trip added to every request. Without a window the friend watching made 2.56 pulls per round. With 75 ms it made 2.00, the minimum for three pushes spread over more than one pull. Only follow-ups pay the 75 ms. The first nudge never does.
- The server sends a WebSocket ping and a `ping` message every 30 s. If the client receives no message for 50 s, it closes and reconnects. Ping frames count too where the platform exposes them. The server's 30 s ticker and 5 s write timeout put the worst-case send gap at 35 s, so 50 s leaves 15 s of network and timer headroom (the server's own 10 s pong wait runs inside that ticker cycle and closes stalled sockets from the server side first). A silently dead socket is noticed 20 to 50 s after it dies, and at most 50 s after the last keepalive (it was 45 to 75 s with a 75 s timeout). Going lower would mean pinging more often, and every ping wakes the phone's radio, so the interval stays at 30 s. The server refuses `LITE_LIVE_PING_INTERVAL` above 30 s, because slower pings would make idle sockets reconnect. Change the two values together.
- Reconnect with the same backoff as HTTP: random wait between 0 and `min(60 s, 1 s × 2^attempt)`. Reset `attempt` on `hello`. If a sync request succeeds while the socket waits to reconnect, reconnect at once, at most once between two `hello`s. A network that lets HTTP through and blocks WebSockets then costs one extra attempt per streak, not one per sync.
- On foreground or network back, the app reconnects at once, like the sync loop.
- React Native's `WebSocket` doesn't expose the HTTP status of a failed handshake. So the server always completes the upgrade, then closes at once with a code if something is wrong: 4401 for a bad token, 4426 for a protocol below the minimum, 4400 for a protocol above the server's (or a missing header). Handle them like `401`, `426` and `400 protocol_too_new` on HTTP. After 4401, don't reconnect. After the other two, reconnect only if the `/v1/meta` check finds [a version both sides know](../sync-protocol.md#a-server-older-than-the-app).

### Server rules

The server keeps an in-memory hub: user ID to open sockets (with each socket's `deviceId`), and user ID to friend IDs for every user. It loads all friendships at startup, a few rows for a friend group, and updates the map in the same code path that commits a friendship change. Recipients of a push are then a map lookup, whether or not the pusher has a socket open. One server process is enough for month one. Running more than one would need Postgres `LISTEN/NOTIFY` between them.

A send that would block (slow client, buffer full) drops the message. Losing a nudge is fine.

### "Friend is training now" from start to end

1. Ria starts a workout. Ria's phone pushes the new workout, and the first set once it's done.
2. The server commits and sends `changed {owner: Ria}` to Sam at once.
3. Sam's app pulls at once. Ria's in-progress workout arrives with one completed set. The friends screen shows Ria as training now while the socket is open ([UI.md](../UI.md)), with the current exercise taken from the most recently completed set.
4. Each set Ria completes repeats steps 1 to 3. Sets are minutes apart, so each one is a leading-edge `changed` and Sam's app pulls the moment it arrives. Sam sees the set one push and one pull after Ria taps done: about 16 ms on loopback (CI fails over 50 ms at p50 or 120 ms at p95), a few hundred ms on a phone network. Two edits from Ria inside one second, like a set and a quick weight fix, reach Sam at most a second apart.
5. Ria finishes. The push sets `finishedAt`, Sam pulls, and the row changes to "last workout".
6. If Ria's phone dies mid-workout, the workout stops counting as training now 3 hours after its last `updatedAt`. No message is needed.

## Watch relay

The watch never talks to the server. It talks to the phone app over the Wearable Data Layer, through the local Expo module in `apps/mobile`. The phone owns the workout. The watch shows it and sends commands.

### Channels

| Path | Direction | Data Layer API | What |
|---|---|---|---|
| `/lite/v1/state` | Phone to watch | `DataClient` data item, overwritten on each change | The current workout state |
| `/lite/v1/cmd/<msgId>` | Watch to phone | `DataClient` data item, one per command | A command |

Both use `DataClient` because data items persist and sync when the connection comes back. That's the watch's local queue: a tap while Bluetooth is down creates a data item, and Google Play services delivers it when the phone is reachable. Nobody writes their own retry loop. `MessageClient` would drop messages while disconnected.

Every `PutDataRequest` in both directions calls `setUrgent()`. Without it, the Data Layer may batch items and deliver them up to about 30 minutes later.

All payloads are UTF-8 JSON with `"v": 1` (see [versioning](../sync-protocol.md#watch-and-phone)).

### Phone to watch: state

```json
{
  "v": 1,
  "phoneMaxV": 1,
  "workoutId": "0193...",
  "title": "Push",
  "startedAt": "2026-12-15T09:00:00.000Z",
  "weightUnit": "kg",
  "upcoming": [
    { "setId": "...", "entryId": "...", "exerciseName": "Bench Press (Barbell)",
      "setNumber": 3, "setCount": 4, "type": "normal",
      "weightG": 100000, "reps": 5, "weightFromPrevious": false, "repsFromPrevious": false,
      "durationS": null, "durationFromPrevious": false, "distanceM": null, "restSeconds": 120 },
    { "setId": "...", "entryId": "...", "exerciseName": "Bench Press (Barbell)",
      "setNumber": 4, "setCount": 4, "type": "normal",
      "weightG": 100000, "reps": 5, "weightFromPrevious": true, "repsFromPrevious": false,
      "durationS": null, "durationFromPrevious": false, "distanceM": null, "restSeconds": 120 }
  ],
  "restEndsAt": "2026-12-15T09:14:30.000Z",
  "lastPr": { "setId": "...", "kinds": ["weight"] },
  "handled": [ { "msgId": "...", "ok": true }, { "msgId": "...", "ok": false, "reason": "set_removed" } ]
}
```

- `workoutId: null` means no workout is running. The watch shows its idle screen. `title`, `startedAt`, `restEndsAt` and `lastPr` are then null and `upcoming` is empty, but `handled` is still filled, so a command that arrives after a finish still gets its answer.
- The running workout is the user's own workout with `finishedAt: null`. If there is more than one, the phone uses the one with the latest `startedAt`.
- `upcoming` is the next 10 incomplete sets in workout order. The first is current. After a side of a split set or a drop under one, what follows it in that exercise comes first, as in the phone's deck (`nextPart` in `packages/core/src/workout/split-sets.ts`). That's the next drop under the set once both sides are done. An empty list means everything is done. Ten sets let the watch keep going through several taps while Bluetooth is down.
- Workout order is entry `position`, then set `position` within the entry. Supersets don't change it in month one.
- `setNumber` is the set's 1-based place among all sets of its entry, warm-ups included. `setCount` is the number of sets in the entry, done or not. So after two of four bench sets are done, the current one is `setNumber: 3, setCount: 4`.
- `weightG` and `reps` are what a tap on the set logs. That's the set's own value, or, when the user left it empty, the value from the set's previous performance: the same set number of the same exercise in the user's newest finished workout that started before this one and had it (`LookupPreviousPerformance` in `packages/core/src/workout/previous-performance.ts` has the full rule). Each field is filled on its own, and a value the user entered, 0 included, is never replaced. Null means a tap logs it empty, or gets `reps_missing` when the exercise is counted in reps.
- `side` is `"left"` or `"right"` on a [split set](data-model.md#split-sets), and missing on an even one. The set stays in `upcoming` until both sides are done. `weightG`, `reps` and the two flags are then that side's, filled from the same side last time. The side is the opposite of the one logged last in that exercise, or the one that's left. Later sets show the side they'll start with if you keep alternating.
- `durationS` follows the same rule for a timed exercise (kind `duration`, like Plank). Its sets take only a time from the previous performance, never weight or reps. 0 seconds isn't a time, so 0 counts as empty, in the set and in the previous one. If `durationS` is null or 0 on a timed set, a tap gets `time_missing`. For every other exercise, `durationS` is the set's own value and is never filled.
- `weightFromPrevious`, `repsFromPrevious` and `durationFromPrevious` are true when that field came from the previous performance. The watch can show those values greyed, like the phone's hints. A tap logs them either way. Phones from before these fields don't send them, so the watch treats a missing key as false (see [versioning](../sync-protocol.md#watch-and-phone) for unknown and missing keys).
- Once a tap fills a set, the values are the set's own. Unticking keeps them, so the next state shows them with the flags false, and other devices pull them as real values. If done and undone for an empty set reach the phone in reverse order, the late done is skipped and the set stays empty, so the next state shows the same numbers as hints with the flags true. Either way the set is incomplete. Telling a filled value from a typed one on undo would need stored state the set doesn't have.
- The tap fills from the phone's current view of the workout. If the phone reordered, added or deleted sets since the watch's last state, the tap can log a different previous set than the watch showed, like any other phone edit that wins a race.
- `restSeconds` is how long to rest after that set, using the same rules as the phone (`effectiveRestSecondsAfter` in `packages/core/src/rest-timer.ts`): the entry's own `restSeconds` (from the routine or an edit in this workout), else the rest remembered for that exercise on this phone, else the default rest in Settings (90 s by default). It assumes sets earlier in `upcoming` are done in order, so it's null when "Start after each set" is off, the exercise's rest is Off (`0`), the set belongs to a warm-up group, or a later set in its drop group is still open. For a split set with both sides open it's the rest after the side shown, which comes before any drop.
- `restEndsAt` is wall-clock time: the `completedAt` of the most recently completed set (latest `completedAt`, not position) plus the rest after that set under the same rules. It's null when no set is done, that set has no rest, or no set is left. Because the phone derives it from the last completed set and current rest settings rather than syncing the phone's live timer, changing a rest setting mid-workout updates `restEndsAt` too. It can be in the past, and the watch doesn't buzz for a past time. The watch schedules its own vibration for it, so the buzz doesn't depend on Bluetooth.
- When the current set shows a side and the last logged set is a split one of the same exercise, `restEndsAt` is that side's own rest: when it was last logged, plus the rest after it under the same rules. It's null if that side hasn't been logged yet. `otherRestEndsAt` is the other side's rest, and the key is missing when there isn't one. Logging an even set or another exercise ends both, and so does finishing a set that has a drop to do. The phone can't tell from the rows when a drop was added. So a drop you add under a set that was already done ends the rests from before that set was finished too, also where the phone's own timer keeps the other side's.
- `lastPr` is the completed set with non-empty `prKinds` and the latest `completedAt`. A split set counts from its later side, here and in `restEndsAt`. The watch buzzes when `lastPr.setId` changes to one it hasn't buzzed for. Unticking a PR set can move `lastPr` back to an older set, which the watch has already buzzed for.
- `handled` holds the last 100 command results, newest last. The watch uses it to clear pending commands and to show failures. A result the phone sends again for a duplicate delivery counts as new and goes last, even if the command is older than the other 99.
- `phoneMaxV` is the highest command version the phone understands. The watch never sends a higher `v`. If it would need to, it shows "Update lite on your phone".

The phone rewrites the state item whenever the workout changes, from any source: a tap on the phone, a watch command, a pull that brought in an edit from another device, or a change to the phone's rest settings (a picked rest for an exercise, the default rest, or "Start after each set"). A pull that changed one of the user's finished workouts counts too, because `upcoming` shows values from them. Changes within 16 ms (about one frame) go out as one write. The phone skips a write whose bytes match the last one it made, except on app start and when `NodeClient` reports the watch connected again, when it always writes.

The state is at most about 19 KiB: 10 upcoming sets with 100-character names, a 100-character title and 100 `handled` results. The Data Layer's limit for one item is 100 KiB. If a state is ever bigger, the phone drops the oldest `handled` results until it fits.

### Watch to phone: commands

```json
{ "v": 1, "msgId": "0193...", "t": "setDone", "workoutId": "...", "setId": "...",
  "completedAt": "2026-12-15T09:12:30.512Z" }
```

| `t` | Fields | Phone does |
|---|---|---|
| `setDone` | `workoutId`, `setId`, `completedAt`, and `side` for a split set | Marks the set done with `completeSet` in `core`. Empty weight or reps, or a timed set's empty time, are filled from the previous performance, the values `upcoming` showed unless the phone reordered, added or deleted sets since |
| `setUndone` | `workoutId`, `setId`, and `side` for a split set | Same `core` call as unticking a set on the phone |

`msgId` is a UUIDv7 from a monotonic generator on the watch, so later commands always sort after earlier ones.

`completedAt` is an RFC 3339 UTC timestamp with a 4-digit year, ending in `Z`, with 0 to 9 fraction digits. `Instant.now().toString()` on the watch is fine, including on a whole second, where it drops the fraction. The phone stores it with exactly three fraction digits, like every other timestamp. Anything else, including an offset other than `Z` or a date that doesn't exist such as February 30, gets `invalid`.

The watch doesn't edit weight or reps in month one (decision 6). That removes the only real phone/watch race over a field. A tap on a set with empty weight or reps, or a timed set with no time, does write the filled values, in the same op as `completedAt`, like accepting the hint on the phone, though the phone's hint for a later set is the set above it ([the set row](../UI.md)). If another device typed a weight into that set and the phone hasn't pulled it yet, the later op wins, as with any phone edit.

The watch creates the data item and updates its own screen at once: it marks the set done in its copy of `upcoming`, moves to the next one, and starts the rest timer from `restSeconds`. It keeps the command in a pending list and shows pending commands on top of the last state it received. A command leaves the pending list only when a state arrives whose `handled` list contains its `msgId`. Commands and state updates live at different Data Layer paths and can arrive out of order, so the watch never clears a command just because its item was deleted or because a newer command was handled.

### How a watch tap reaches the outbox

1. The watch writes `/lite/v1/cmd/<msgId>`.
2. The Data Layer delivers it. If the phone app is running, the Expo module's `WearableListenerService` forwards it to JS at once. If not, the data item waits, and the module lists all `/lite/v1/cmd/*` items when the app starts. The module forwards only `DataEvent.TYPE_CHANGED`. Deletions, including the phone's own, aren't commands. During a workout, the app runs an Android foreground service with the workout notification, so it's normally running.
3. JS processes all pending commands in `msgId` order, one at a time. `msgId` order is lowercase string order, which for UUIDv7 is creation order. For each, in one SQLite transaction:
   - If `msgId` is in the `watch_inbox` table, skip to step 4. It was already handled.
   - If `watch_inbox` already has a higher `msgId` with `ok: true` for the same `setId` and `side`, record `ok: true` and write nothing. A newer command for that set or side has already been applied, and this one arrived late. Failed results don't count here, so a rejected newer command never makes an older one look applied.
   - If the workout is gone or belongs to someone else, record `ok: false` with `reason: "set_removed"`.
   - If the workout is finished, record `ok: false` with `reason: "workout_finished"`. This comes before the set check, because finishing deleted the incomplete sets and "Workout already finished" is the more useful message.
   - If the set is gone, belongs to a different workout than the command names, or belongs to someone else, record `ok: false` with `reason: "set_removed"`.
   - If the set is split and the command has no `side`, record `ok: false` with `reason: "side_missing"`. An older watch app sends that. If the set no longer has the side the command names, the reason is `side_removed`.
   - If the set has no reps, no previous performance fills them, and the exercise is counted in reps, record `ok: false` with `reason: "reps_missing"` and write nothing ([the set row](../UI.md)).
   - If the exercise is timed, the set has no time and no previous performance fills it, record `ok: false` with `reason: "time_missing"` and write nothing.
   - Otherwise call `completeSet` or `uncompleteSet` in `core`. It writes the set and appends the outbox op. A `setDone` for a set that is already done completes it again with the new `completedAt`.
   - Insert `msgId`, `setId`, `side` and the result into `watch_inbox`.
4. After commit, rewrite the state item with the result in `handled`, then delete the command's data item. State goes first so the watch receives `handled` as soon as possible and a crash before delete still leaves the result on the watch. The phone deletes an item only if its `msgId` is in the `handled` list it just wrote. The Data Layer only syncs the latest value of the state item, so two writes in quick succession can reach the watch as one. That's why the phone never writes more than 100 new results (the size of `handled`) within one second, however the commands arrive. With a longer backlog, it handles the oldest 100 by `msgId`, and the next ones a second later. While `NodeClient` reports the watch disconnected, the phone still applies every command, so its own screen is current. It holds their results, leaving them out of every state it writes, and doesn't delete their items, because the watch would only get the latest state on reconnect. The phone reads the connection state when it starts, then follows `NodeClient`'s changes. If it can't read it, it keeps what it last knew. On reconnect, including a restart that finds the watch back, it first writes the results it sent in the second before the drop again. Nothing new goes out before that write, and the repeated results count against the usual pacing from that moment, so the held ones follow within the 100-per-second limit.

This pacing assumes the watch reads each state within about a second while connected. Nothing confirms that it did. A slow link during a backlog of more than 100 can still leave some commands pending on the watch. Month one accepts that gap. Closing it would need an acknowledgement from the watch.

If the transaction fails (a SQLite error, not one of the outcomes above), nothing is recorded and the data item stays. The phone tries it again after 1 s, doubling up to 30 s, and also whenever it lists `/lite/v1/cmd/*`: on app start, on reconnect, and before a finish. If the state write or the delete fails after a commit, the phone keeps the item and retries the write and the delete on the same schedule. It doesn't apply the command again. Once a result has gone out in a state, a failing delete is only retried, and the result doesn't take space in `handled` from newer ones.

A command the phone can't run is answered `ok: false` with `reason: "invalid"` and deleted. That covers bad JSON, a missing or malformed field, an unknown `t` at a `v` the phone knows, a `completedAt` that isn't a timestamp, a `side` other than left or right, and a `msgId` that doesn't match the item's path. The answer uses the `msgId` from the path when it has one, because that's the ID the watch tracks. An `invalid` row in `watch_inbox` has no `setId`, so it never hides an older real command for the same set. An item whose path and payload both lack a usable `msgId` is deleted without an answer, because the watch can't match one. A command with a higher `v` than `phoneMaxV` stays in the Data Layer, unanswered, as [versioning](../sync-protocol.md#watch-and-phone) says.

The command ID (`msgId`) and the outbox `opId` are different IDs. `watch_inbox` makes a command apply once on the phone. `opId` makes the op apply once on the server. A crash at any step either redoes the step or skips it on retry. It never writes the set twice.

On `ok: false`, the watch shows "Set was removed on phone", "Workout already finished", "Add reps on phone", "Add a time on phone" for `time_missing`, "Pick a side on phone" for `side_missing`, or "Side was removed on phone" for `side_removed`. Each shows for 2 seconds. For `invalid` or any reason it doesn't know, it shows "Couldn't apply on phone".

`watch_inbox` keeps the last 500 IDs, oldest by insertion dropped first. It never drops a row whose data item the phone hasn't deleted yet, which a finish over a long backlog can cause. Data items for older commands are long gone by then. Its columns are `msg_id` (unique), `set_id` (null for `invalid`), `side` (null for an even set), `ok`, `reason` and `handled_at`, with an index on `(set_id, msg_id)` for the "higher `msgId` for the same set" check (`WHERE set_id = ? AND side IS ? AND ok = 1`). It's local only, and pulls and full resyncs don't touch it.

### Finishing a workout on the phone

Finishing deletes incomplete sets (decision 11). Before it decides which sets are incomplete, the phone lists `/lite/v1/cmd/*` and processes every pending command. So a tap that already reached the phone's Data Layer counts. The relay runs the finish as one job with that processing, so no command is applied between the two, and commands delivered while it runs are processed before the finish too. If one arrives while the finish transaction itself runs, the phone rolls the finish back, handles the command, and tries again. It rolls back up to 5 times, and the sixth attempt finishes regardless. A command that lands during the final commit gets `workout_finished`. If a command's transaction fails, the phone doesn't finish. It says the watch tap couldn't be saved and offers "Try again" and "Finish anyway". "Finish anyway" finishes without that command, which then gets `workout_finished`. If only listing the Data Layer fails, the finish goes ahead. The results go to the watch after the finish, at the usual pace. Finishing a workout that's already finished changes nothing.

A tap still in transit over Bluetooth can't be seen. It arrives after the finish and gets `workout_finished`. To make that rare, if `NodeClient` reports no connected watch when the user taps finish, the finish dialog adds "Your watch is disconnected. Sets you tapped there since then will be lost." Month one accepts that gap.

### Races between phone and watch

The phone is the only writer, so the server never sees a phone/watch conflict. Locally, a phone tap applies at once. A watch command applies when it's processed, after any newer command for the same set.

- **Watch taps done, user edits reps on the phone before it arrives.** The command carries no reps, so the phone's edit stays.
- **Watch taps done, phone also taps done on the same set.** The set is completed twice with slightly different `completedAt`. The second write wins. Harmless.
- **Watch taps done on set 3 while the phone has moved on.** The command names its `setId`, so it completes set 3, not whatever is current on the phone.
- **Watch taps done then undone while disconnected.** The Data Layer doesn't promise to deliver separate items in order. If they arrive together, they run in `msgId` order. If `setUndone` arrives first, it applies, and the late `setDone` is skipped because `watch_inbox` already has a higher `msgId` for that set. Either way the set ends undone.
- **The watch's screen is stale.** The watch shows its pending commands on top of the last state.

The watch never creates or deletes sets in month one.

### Phone offline, watch connected

Internet access only matters to the outbox. A watch command becomes an outbox op like any other, and it goes to the server when the phone is online. See [example 2](examples.md#2-a-set-done-on-the-watch-while-the-phone-is-offline).

# Live channel and watch relay

Part of the [sync protocol](../sync-protocol.md).

## Live channel

The live channel is a nudge. It tells a client that something it can see has changed, and the client pulls. It never carries workout data.

That keeps one code path for data. Everything the friends screen shows, live or not, comes from SQLite, filled by pull. Missing a message costs nothing, because the next pull (on reconnect, on foreground, after a push) catches up. The cost is one pull per update, about 2 KiB gzipped for an in-progress workout, which is fine for a friend group.

### Connecting

`GET /v1/live` with `Upgrade: websocket`, plus the usual `Authorization` and `X-Lite-Protocol` headers. React Native's `WebSocket` accepts headers in its third constructor argument on both platforms.

The client opens the socket when the app comes to the foreground and closes it when the app goes to the background. One socket per app.

### Messages

All messages are JSON text frames from server to client. The client sends nothing but pong frames.

```json
{ "t": "hello", "v": 1 }
```

Sent once after connect. The client pulls when it gets this, because it may have missed changes while disconnected.

```json
{ "t": "changed", "owner": "b2..." }
```

Something `owner` wrote changed, and you might be able to see it. `owner` is yourself (a change from your other device) or a friend. The client pulls. The server sends this after:

- a push from `owner` commits. Sent to all of `owner`'s friends' sockets and `owner`'s own sockets, except the socket of the device that pushed (matched by `deviceId`).
- an invite is accepted, or a friendship ends. Sent to both users.

The server doesn't check whether the change is visible to the recipient. A friend editing a routine wakes you for an empty pull, which hits the fast path. Checking would cost a query per recipient on every push.

The server sends at most one `changed` per owner per socket per second. Extra ones are dropped. Clients must not care how many arrive.

Unknown `t` values are ignored, so the server can add message types.

### Client rules

- On `hello` or `changed`, schedule a pull 300 ms later. Further messages in that window join the same pull. If a pull is running, run one more after it finishes.
- The server sends a WebSocket ping every 30 s. If the client hears nothing for 75 s, it closes and reconnects.
- Reconnect with the same backoff as HTTP: random wait between 0 and `min(60 s, 1 s × 2^attempt)`.
- A close with code 4401 means the token was rejected. 4426 means the protocol is too old. Handle them like `401` and `426` on HTTP, and don't reconnect.

### Server rules

The server keeps an in-memory hub: user ID to open sockets, and user ID to friend IDs. It loads a user's friend set from Postgres when their first socket connects, and updates it when a friendship is created or deleted. One server process is enough for month one. Running more than one would need Postgres `LISTEN/NOTIFY` between them.

A send that would block (slow client, buffer full) drops the message. Losing a nudge is fine.

### "Friend is training now" from start to end

1. Ria starts a workout. Ria's phone pushes the new workout, and the first set once it's done.
2. The server commits and sends `changed {owner: Ria}` to Sam.
3. Sam's app pulls. Ria's in-progress workout arrives with one completed set. The friends screen shows Ria as training now, with the current exercise taken from the most recently completed set.
4. Each set Ria completes repeats steps 1 to 3. Sam sees it within about a second.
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

All payloads are UTF-8 JSON with `"v": 1` (see [versioning](../sync-protocol.md#watch-and-phone)).

### Phone to watch: state

```json
{
  "v": 1,
  "workoutId": "0193...",
  "title": "Push",
  "startedAt": "2026-12-15T09:00:00.000Z",
  "weightUnit": "kg",
  "current": {
    "entryId": "...", "setId": "...", "exerciseName": "Bench Press (Barbell)",
    "setNumber": 3, "setCount": 4, "type": "normal",
    "weightG": 100000, "reps": 5, "durationS": null, "distanceM": null
  },
  "next": { "exerciseName": "Bench Press (Barbell)", "setNumber": 4, "weightG": 100000, "reps": 5 },
  "restEndsAt": "2026-12-15T09:14:30.000Z",
  "lastPr": { "setId": "...", "kinds": ["weight"] },
  "handled": [ { "msgId": "...", "ok": true }, { "msgId": "...", "ok": false, "reason": "set_removed" } ]
}
```

- `workoutId: null` means no workout is running. The watch shows its idle screen.
- `current` is the first incomplete set in the workout. `null` means everything is done.
- `restEndsAt` is wall-clock time. The watch schedules its own vibration for it, so the buzz doesn't depend on Bluetooth.
- `lastPr` is the most recent set with non-empty `prKinds`. The watch buzzes when `lastPr.setId` changes to one it hasn't buzzed for.
- `handled` holds the last 20 command results, newest last.

The phone rewrites the state item whenever the workout changes, from any source: a tap on the phone, a watch command, or a pull that brought in an edit from another device.

### Watch to phone: commands

```json
{ "v": 1, "msgId": "0193...", "t": "setDone", "workoutId": "...", "setId": "...",
  "completedAt": "2026-12-15T09:12:30.512Z", "weightG": 102500 }
```

| `t` | Fields | Phone does |
|---|---|---|
| `setDone` | `workoutId`, `setId`, `completedAt`, and `weightG` / `reps` only if the user changed them on the watch | Same `core` call as tapping "set done" on the phone, with these values |
| `setUndone` | `workoutId`, `setId` | Same `core` call as unticking a set on the phone |

Weight and reps are only sent if the user changed them with the crown. Otherwise the phone keeps its own values, which matters for [races](#races-between-phone-and-watch).

The watch creates the data item and updates its own screen right away (next set, start rest timer). It keeps the command in a pending list until the state's `handled` list includes its `msgId`.

### How a watch tap reaches the outbox

1. The watch writes `/lite/v1/cmd/<msgId>`.
2. The Data Layer delivers it. If the phone app is running, the Expo module's `WearableListenerService` forwards it to JS at once. If not, the data item waits, and the module lists all `/lite/v1/cmd/*` items when the app starts. During a workout, the app runs an Android foreground service with the workout notification, so it's normally running.
3. JS processes commands in `completedAt` order. For each, in one SQLite transaction:
   - If `msgId` is in the `watch_inbox` table, skip to the last step. It was already handled.
   - Call the same `core` function the phone UI calls. It writes the set and appends the outbox op, exactly as a phone tap does.
   - Insert `msgId` into `watch_inbox`.
4. After commit, delete the data item and rewrite the state item with the result in `handled`.

The command ID (`msgId`) and the outbox `opId` are different IDs. `watch_inbox` makes a command apply once on the phone. `opId` makes the op apply once on the server. A crash at any step either redoes the step or skips it on retry. It never writes the set twice.

If the set no longer exists (deleted on the phone, or the workout finished), the phone records `ok: false, reason: "set_removed"` or `"workout_finished"`, and the watch shows "Set was removed on phone" for 2 seconds.

`watch_inbox` keeps the last 500 IDs. Data items for older commands are long gone by then.

### Races between phone and watch

The phone is the only writer, so the server never sees a phone/watch conflict. Locally, the phone applies changes in the order they reach it.

- **Watch taps done, user edits reps on the phone before it arrives.** If the watch user didn't touch reps, the command carries no reps, and the phone's edit stays. If they did, the command's reps win because they arrive later.
- **Watch taps done, phone also taps done on the same set.** The set is completed twice with slightly different `completedAt`. The second write wins. Harmless.
- **Watch taps done on set 3 while the phone has moved on.** The command names its `setId`, so it completes set 3, not whatever is current on the phone.
- **The watch's screen is stale.** The watch shows its own pending commands on top of the last state, and drops them from the overlay once `handled` lists them.

The watch never creates or deletes sets in month one (open question 6).

### Phone offline, watch connected

Internet access only matters to the outbox. A watch command becomes an outbox op like any other, and it goes to the server when the phone is online. See [example 2](examples.md#2-a-set-done-on-the-watch-while-the-phone-is-offline).

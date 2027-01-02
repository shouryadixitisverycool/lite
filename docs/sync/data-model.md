# Data model

Part of the [sync protocol](../sync-protocol.md).

Every synced row has these fields on the wire, besides its own:

| Field | Type | Notes |
|---|---|---|
| `id` | UUID | Picked by the creating device. Never changes. |
| `ownerId` | UUID | The user who created the row. Set by the server from the token on create, never sent in a push. Only the owner can write the row, except that a workout's owner can delete [comments](#comment) on it. |
| `updatedAt` | timestamp | Server time of the last write. Read-only. |

A deleted row becomes a tombstone on the server. Its ID can never be used again: any later write to it is rejected with `deleted`. Deleting is final. The one entity that needs undo, reactions, uses a `removed` field instead.

## Field rules

- **Create** is a push with a row ID the server hasn't seen. It must include every field marked required. Missing optional fields get the default shown.
- **Patch** is a push for an existing row. It includes only the fields that changed. A field set to `null` is cleared. A field left out is unchanged.
- Fields marked **immutable** can only be set on create. A patch that changes one is rejected with `invalid`. A patch that repeats the same value is fine.
- Unknown fields in a push are rejected with `invalid`, so a typo fails loudly instead of being dropped.
- Units: grams, meters, seconds. Timestamps are device time and only for display (see [clocks](../sync-protocol.md#clocks)).

## Who sees what

| Entity | Owner's devices | Friends |
|---|---|---|
| `profile` | Yes | `displayName` only, through the pull `owners` list |
| `workout` | Yes | Yes, unless it's `private`, with only completed sets. In-progress ones too. See [visibility](push-pull.md#visibility). |
| `exerciseEntry` | Yes | Only entries with at least one completed set |
| `set` | Yes | Only sets with `completedAt` set. The other side of a [split set](#split-sets) only once it's logged. |
| `customExercise` | Yes | Only with a visible workout that has a completed set of it. Needed to show the name. |
| `exerciseNote`, `exerciseSetting`, `inboxMark` | Yes | No |
| `routine`, `routineFolder` | Yes | No |
| `bodyWeight` | Yes | No |
| `reaction`, `comment` | Yes, while they can see the workout | Everyone who can see the workout it's on: the workout's owner and the owner's friends. Whether they're friends with the author doesn't matter. See [social.md](social.md#who-sees-what). |

## Entities

### profile

One per user. `id` is the user ID. The accounts PR creates it at sign-up, so clients only patch it.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `displayName` | string, 1–50 chars | | Shown to friends |
| `weightUnit` | `"kg"` or `"lb"` | | Display only. Storage is always grams. Default `"kg"`. |
| `privateByDefault` | boolean | | Default `false`. `true` makes new workouts [private](social.md#the-default). Only its owner ever gets it. `core` sends it in an op of its own. |

### workout

| Field | Type | Req. | Notes |
|---|---|---|---|
| `title` | string, 1–100 chars | yes | |
| `notes` | string, max 2,000, or null | | Friends see it (decision 1) |
| `startedAt` | timestamp | yes | |
| `finishedAt` | timestamp or null | | `null` means in progress. Setting it finishes the workout. Clearing it resumes. An app sends the last logged set's time for a workout finished more than three hours after it. |
| `routineId` | UUID or null | | Routine it was started from. Not checked by the server, since the routine may be deleted. |
| `source` | `"app"` or `"hevy"` | | Immutable. Default `"app"`. |
| `private` | boolean | | Default `false`, or the owner's [`privateByDefault`](social.md#the-default) for a workout from the app. `true` hides the workout from everyone but its owner. See [private workouts](social.md#private-workouts). |

A user can have more than one in-progress workout (two devices offline). The UI shows the most recently started one as current. The friends screen shows the one with the latest `startedAt` (see [visibility](push-pull.md#visibility)).

Deleting a workout deletes its exercise entries and sets on the server in the same transaction. Its reactions and comments stay in the database, but pull never sends them again, because they travel inside the workout.

### exerciseEntry

One exercise within a workout, holding its sets.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `workoutId` | UUID | yes | Immutable. Must be the owner's, not deleted. |
| `exerciseId` | UUID | yes | A library exercise or one of the owner's custom exercises. The server doesn't check which (see [library](#seeded-exercise-library)). |
| `position` | integer ≥ 0 | yes | Order in the workout. Ties sort by `id`. |
| `supersetGroup` | integer or null | | Entries with the same number in one workout form a superset |
| `restSeconds` | integer 0–3,600, or null | | Rest timer for this exercise |
| `sides` | `1`, `2` or null | | Default `null`, which means the exercise's default. How many times each set's weight x reps counts toward volume. See [per-side lifts](#per-side-lifts). |
| `notes` | string, max 2,000, or null | | For this workout only. Friends see it. The note that stays with the exercise is an [`exerciseNote`](#exercisenote). |

Deleting an entry deletes its sets.

Reordering: the client renumbers the entries whose position changed and sends one patch per moved entry. Two devices reordering at once can interleave. The list is still a valid order, and the user can fix it.

### set

| Field | Type | Req. | Notes |
|---|---|---|---|
| `workoutId` | UUID | yes | Immutable. Must equal the entry's `workoutId`. Sent so the server can find the workout without a lookup. |
| `entryId` | UUID | yes | Immutable. A set can't move between entries. Delete and recreate instead. |
| `position` | integer ≥ 0 | yes | Order within the entry. Ties sort by `id`. |
| `type` | `"normal"`, `"warmup"`, `"drop"`, `"failure"` | | Default `"normal"` |
| `weightG` | integer, -500,000 to 1,000,000, or null | | Grams. Meaning depends on the exercise kind: added weight for weighted bodyweight, assistance for assisted. Negative only for assisted. |
| `reps` | integer 0–1,000, or null | | |
| `durationS` | integer 0–86,400, or null | | |
| `distanceM` | integer 0–1,000,000, or null | | |
| `rpe` | number 1–10 in steps of 0.5, or null | | |
| `completedAt` | timestamp or null | | `null` means planned. Setting it means done. Clearing it means undone. On a [split set](#split-sets) it means one side is done. |
| `side` | `"left"`, `"right"`, `"leftOnly"`, `"rightOnly"` or null | | Default `null`, an even set. See [split sets](#split-sets). |
| `otherWeightG` | like `weightG` | | The other side's weight |
| `otherReps` | like `reps` | | The other side's reps |
| `otherCompletedAt` | timestamp or null | | When the other side was logged |
| `prKinds` | array of `"weight"`, `"reps"`, `"volume"`, `"oneRm"`, `"duration"`, `"distance"` | | Default `[]`. Computed by the owner's `core` when the set is completed or edited, and sent like any other field. Friends' apps display it and never recompute it. |

PR flags are data, not something the server derives. That keeps PR logic in one place (`core`) and lets friends see the PR badge the owner saw. If two devices disagree, the last write wins like any field. `core` recomputes when the user changes history on this device (logs, edits or deletes a set or workout, or imports) and sends patches for any set whose `prKinds` changed. Data that arrives by pull never triggers a recompute that writes, except once over the user's own sets when a first sync or full resync reaches `hasMore: false` (see [first sync](push-pull.md#first-sync-and-full-resync)). Otherwise a new phone, getting history page by page in `rev` order, would flag sets as PRs before the older workouts arrived and push wrong badges to friends.

### customExercise

| Field | Type | Req. | Notes |
|---|---|---|---|
| `name` | string, 1–100 chars | yes | |
| `kind` | see below | yes | Immutable. Changing it would change what old sets mean. |
| `equipment` | string from `core`'s list, or null | | |
| `primaryMuscles` | array of muscle names from `core`'s list | | Default `[]` |
| `secondaryMuscles` | same | | Default `[]` |
| `archived` | boolean | | Default `false`. Hides it from the picker. |
| `sides` | `1` or `2` | | Default `1`. The default for entries of this exercise whose own `sides` is null. Null is `invalid`. See [per-side lifts](#per-side-lifts). |

`kind` is one of `"weightReps"`, `"repsOnly"`, `"weightedBodyweight"`, `"assistedBodyweight"`, `"duration"`, `"weightDuration"`, `"distanceDuration"`. Library exercises use the same list. `core` owns what each kind means for PRs and volume.

On an assisted exercise a weight below 0 is help from a band or a machine, so -20,000 is 20 kg of help and -15,000 is the harder set. Its records follow that one line:

- Weight: less help than ever before, or more weight added.
- Reps: more reps than any earlier set with the same or less help. There has to be such a set, and an earlier one with at least as much help. Otherwise 12 reps on a new, stronger band would be a record.
- Help has no volume and no estimated max.

Apps before December 2026 stored typed help as added weight. `core` can turn the sets you pick into help (`changeAddedToHelp`). Those are ordinary set edits.

Custom exercises can't be deleted, only archived. Old workouts still point at them.

### Per-side lifts

For dumbbell curls you enter one dumbbell's weight and lift two. For one-arm lateral raises you do every set once per arm. In both cases one logged set covers both sides: `weightG` and `reps` are per side, and volume counts them twice.

`sides` is that multiplier. A set's volume is `weightG` x `reps` x `sides`, using the first of these that has a value:

1. The entry's `sides`, if it isn't null. For example, someone who logged each arm as its own set stores `1`, so nothing counts twice.
2. The exercise's default: `customExercise.sides`, or the value in the app's bundled library for a library exercise.

Only volume uses `sides`. Weight and estimated 1RM stay per side, and reps show as entered.

A new entry takes its `sides` from the owner's [`exerciseSetting`](#exercisesetting), and stores null if that says the same as the exercise's default. Without a setting it repeats the `sides` of the owner's latest entry for that exercise, and stays null if that was null. That holds for an entry from a routine, a copied workout or the app's exercise picker. Copying a friend's workout never uses the friend's override, because it says how the friend logs. A cloned custom exercise does keep its `sides`, because that describes the exercise.

The app sets `customExercise.sides` when it creates the exercise and doesn't change it later, because that would recount finished workouts. Older apps still can.

When you pick a value in the app, it stores null if the value is the exercise's current default, and `1` or `2` if it isn't. So an entry on the default follows a later correction of that default, and the next workout has no override to repeat.

The server stores `sides` and sends it to the owner's devices and to friends. It doesn't have the library, so it can't resolve a null and never computes volume. Routines have no `sides`: a `sides` key inside a routine's `exercises` is `invalid`.

### Split sets

A set can have a left and a right side, each with its own weight, reps and completion time. It's still one row. `weightG`, `reps` and `completedAt` hold the side logged first, `side` says which one that is, and the `other*` fields hold the other.

| `side` | Meaning |
|---|---|
| null | An even set. The `other*` fields are null and mean nothing. |
| `"left"`, `"right"` | Both sides. The value names the one in `weightG`, `reps` and `completedAt`. Before anything is logged it's `"left"`. |
| `"leftOnly"`, `"rightOnly"` | One side, with no other |

The side logged first gets the old fields because apps older than version 6 read only those. They show it as a normal finished set, and their Finish keeps it. If the fields were fixed as left and right, a set with only its right side done would have no `completedAt`, and an old app's Finish would delete it.

So logging the right side first writes `side: "right"` and swaps the numbers. Unticking the first side while the other is done swaps them too. A swap writes all seven fields.

A set can still end up with `otherCompletedAt` and no `completedAt`. An old app's untick clears only the field it knows, and one phone can untick a side while another logs the other. Records count it as "the other side is done". Totals and history leave the set out until it's repaired. Last time's sets, whether the next workout starts split, and the count of sets not synced yet do include it.

A pull repairs such a set by swapping it, and so does the server's copy that comes with a refused push. For your own set the swap is an ordinary edit and goes to the server. If it stayed on the phone, the next edit of one field would land on the wrong side. Two phones that repair the same set write the same values. A friend's set is only swapped in the local copy. If the server has refused a change to the set, which can be the swap itself, the phone waits until a pull brings the set. The repair doesn't recount `prKinds`, because [pulled data never does](#set), so a record the remaining side holds stays off until the next recount.

The server checks each field on its own and doesn't check that they fit together. A push can carry them in two ops, and either can arrive first or change on another device in between. Friends get `otherWeightG` and `otherReps` only when `otherCompletedAt` is set, because until then they're a plan.

`core` sends the four fields in an op of their own, which may have to [wait for a server update](../sync-protocol.md#a-server-older-than-the-app). When the second side changes `prKinds`, they go in that op too. An op with `prKinds` alone reads as a recount, and friends would get no alert. If `prKinds` changes again while that op waits, `core` changes it in the waiting op, or the old badge would come back with it.

What a split set counts as:

- It's one set. Its volume is both sides added up, each weight times reps. The entry's `sides` doesn't multiply it, because both are already there.
- Weight, reps and estimated max come from the better side. That goes for records, best sets, comparisons and the set shown with a reaction.
- A volume record compares both sides with both sides once a split set is involved, and for every set of an exercise that has a split set in that workout, logged or not. Splitting the same work isn't a record. An even set counts on both sides here even on a ×1 exercise, and a set with only one side counts that side. So an even 20 kg × 8 after a left only 20 kg × 8 is a record.
- Drop sets, timed sets and distance sets stay even. An open split set that becomes a drop loses its sides. One with a logged side keeps them, so no lift is lost.
- A side that isn't logged is a plan and counts for nothing.
- Finishing a workout turns a set with one side done into `leftOnly` or `rightOnly`, and deletes a set with neither.

`packages/core/src/workout/split-sets.ts` is the one place that maps left and right to the fields. Everything else asks it for a side by name.

### routineFolder

| Field | Type | Req. | Notes |
|---|---|---|---|
| `name` | string, 1–100 chars | yes | |
| `position` | integer ≥ 0 | yes | |

Deleting a folder doesn't delete its routines. Clients patch each routine's `folderId` to `null` before deleting the folder. A routine pointing at a deleted folder shows as unfiled.

### routine

| Field | Type | Req. | Notes |
|---|---|---|---|
| `name` | string, 1–100 chars | yes | |
| `folderId` | UUID or null | | |
| `position` | integer ≥ 0 | yes | Order within the folder |
| `notes` | string, max 2,000, or null | | |
| `exercises` | array, max 50 | yes | See below |
| `weekdays` | array of different integers 1–7 | | Default `[]`. See [weekdays](#weekdays) |
| `rightSides` | array, max 1,000 | | Default `[]`. The 16 KB limit on an op's fields comes first, at about 120 items. See [right sides](#right-sides) |

```json
"exercises": [
  {
    "exerciseId": "0190f0a2-...",
    "supersetGroup": null,
    "restSeconds": 120,
    "notes": null,
    "sets": [
      { "type": "warmup", "weightG": 60000, "reps": 10, "durationS": null, "distanceM": null },
      { "type": "normal", "weightG": 100000, "reps": 5, "durationS": null, "distanceM": null }
    ]
  }
]
```

`exercises` is one field. Saving a routine sends the whole array, and the last save wins. A routine is edited in one editor and saved at once, so there's no point syncing its pieces separately. Max 20 sets per exercise.

#### Weekdays

`weekdays` holds the days a routine is planned for, as ISO numbers: 1 is Monday, 7 is Sunday. `[1, 4]` is Monday and Thursday. `[]` is unscheduled, which is the default and what every routine made before version 4 has. The value is a weekday and no date or time zone, so "today" is whatever the phone's local date says.

The server accepts the days in any order and stores them ascending. Duplicates, numbers outside 1–7, fractions and `null` are `invalid`. The array is one field, so the last save wins, separately from the routine's other fields.

`core` always sends `weekdays` in an op of its own, because it may have to [wait for a server update](../sync-protocol.md#a-server-older-than-the-app). Copying a routine copies its days. Starting a workout from one doesn't read them.

#### Right sides

`exercises` holds the left side of a planned [split set](#split-sets). `rightSides` holds the right one:

```json
"rightSides": [
  { "exerciseId": "0190f0a2-...", "setNumber": 2, "weightG": 20000, "reps": 10, "rightWeightG": 17500, "rightReps": 12 }
]
```

`setNumber` starts at 1 and counts every set of that exercise in the routine, also when the routine has the exercise twice. `weightG` and `reps` repeat the left values the item goes with. An older app rewrites `exercises` whole and doesn't know this field, so if its edit changed that set, the values no longer match and `core` reads the set as even. `exerciseId` and `setNumber` are required, and the other four can be null.

Starting a workout from the routine gives a set with an item both sides, left first and nothing logged. If an exercise has no items at all, its sets start the way its [`exerciseSetting`](#exercisesetting) says, with the routine's numbers on both sides if that's split. Without a setting they start split if your last logged set of it was, not counting drops. Drops in the routine always start even. Saving a workout as a routine writes the items, unless you have a setting for the exercise other than `leftRight`. A set with only one side goes in with the same numbers on both if another set of that exercise has both sides. If none has, the sets go in even.

It isn't inside `exercises` because an older app would drop it there on its next save, and an older server rejects a set with a key it doesn't know. Like `weekdays`, it goes in an op of its own.

### exerciseNote

The note a user keeps on an exercise, like a seat height. It shows whenever the exercise comes up in a workout. One per user and exercise, built-in or custom.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `exerciseId` | UUID | yes | Immutable. The server doesn't check that it exists, as for `exerciseEntry`. |
| `text` | string, max 2,000, or null | | `null` means no note |

The ID is `uuidv5(NS_EXERCISE_NOTE, ownerId + ":" + exerciseId)`, so two phones that write a note offline write the same row and the last one sent wins. The server rejects any other ID as `invalid`, so nobody can take the ID of someone else's note.

Clearing a note sets `text` to `null`. Notes can't be deleted, because a tombstoned ID could never be used again.

Only its owner ever gets it. A change doesn't move the counter friends see. Nothing copies it into `exerciseEntry.notes` or a routine, because friends see workouts: the app reads it beside them.

`core` always sends both fields, so an op works whether or not the server has the row. It needs version 5, and [waits for a server update](../sync-protocol.md#a-server-older-than-the-app) on an older one.

### exerciseSetting

How a user does an exercise. One per user and exercise, built-in or custom. Without one, the app goes by what they did last.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `exerciseId` | UUID | yes | Immutable. The server doesn't check that it exists, as for `exerciseEntry`. |
| `doneAs` | string, see below | yes | Never null |

| `doneAs` | New sets | The new entry's `sides` |
|---|---|---|
| `"once"` | Even | 1 |
| `"each"` | Even | 2 |
| `"leftRight"` | [Split](#split-sets) | 2 |
| `"left"`, `"right"` | `leftOnly` or `rightOnly` | 1 |

It only decides how new entries and sets start. The app writes the result on the entry and its sets, so what a workout counts as never depends on this row. The server, friends and older apps need nothing from it. Changing it also changes the sets with nothing logged in a running workout, as ordinary set edits. `packages/core/src/workout/exercise-settings.ts` has the rules.

The ID is `uuidv5(NS_EXERCISE_SETTING, ownerId + ":" + exerciseId)`. Like an [`exerciseNote`](#exercisenote), it can't be deleted, the last one sent wins, the server rejects any other ID as `invalid`, only its owner ever gets it, and a change doesn't move the counter friends see.

`core` always sends both fields. It needs version 7, and [waits for a server update](../sync-protocol.md#a-server-older-than-the-app) on an older one. The app that made it uses it meanwhile. A client that gets a `doneAs` it doesn't know acts as if there were no setting.

### inboxMark

How far a user has read their notifications, so a second phone doesn't show them as new again. The notifications don't sync: each app works them out from the workouts, reactions, comments and friends it already has. One row per user and key.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `key` | string, 1 to 100 letters, digits, `-` and `:` | yes | Immutable. What the mark is about: `all`, or one notification as `<kind>:<id>`. The server doesn't read anything into it. |
| `seenAt` | timestamp | | Everything up to then has been read |
| `clearedAt` | timestamp | | Everything up to then has been swiped away |

The later time always wins, field by field, whatever order the ops arrive in. A phone that was offline can't make something new again. A time ahead of the server's clock becomes the server's time. Neither field can be sent as `null`. Pull gives `null` for one that was never set.

Send the time of the newest notification that was on screen, never the phone's own clock. Something that arrives while the list is open then stays new. Don't send it between two pages of a pull: your own rows come first, so a friend's comment that's still to come can be older than what you've got. For `all`, only count times the server set: those of reactions, comments and new friends. Some notifications can happen only once, like a friend's PR in a finished workout. Their time comes from a phone's clock and can be ahead of the server's, so it must not go into `all`, and for their own keys any time at all in `seenAt` or `clearedAt` counts.

The ID is `uuidv5(NS_INBOX_MARK, ownerId + ":" + key)`. Like an [`exerciseNote`](#exercisenote), it can't be deleted, the server rejects any other ID as `invalid`, only its owner ever gets it, and a change doesn't move the counter friends see. It needs version 8.

### bodyWeight

| Field | Type | Req. | Notes |
|---|---|---|---|
| `measuredAt` | timestamp | yes | |
| `weightG` | integer 1–500,000 | yes | |

### reaction

A one-tap reaction to a friend's workout, or to one completed set in it. [social.md](social.md#reactions) has the full rules.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `workoutId` | UUID | yes | Immutable. A workout owned by a current friend and visible to the reactor. |
| `setId` | UUID or null | | Immutable. A completed set in that workout. Missing or `null` means the whole workout. |
| `emoji` | string | | One of 👏 🔥 💪 ❤️ 😂 🤯. Default 👏. |
| `removed` | boolean | | Default `false`. `true` hides the reaction. |

The ID is `uuidv5(NS_REACTION, reactorUserId + ":" + setId)`, or `uuidv5(NS_REACTION, reactorUserId + ":workout:" + workoutId)` for a whole workout, so a second tap from another device hits the same row. The server rejects a new reaction with any other ID. Un-reacting sets `removed: true` and reacting again sets it back. Reactions are never deleted, because a tombstoned ID could never be reused.

Pull nests active reactions in their workout. Clients on version 1 or 2 get set reactions in a top-level list instead, with `workoutId`, `targetOwnerId` (owner of the workout) and `removed`.

The server rejects a reaction with `forbidden` if you can't see the workout, and `invalid` if the set isn't a live, completed set in that workout. Reacting to your own workout or set is `invalid`. A patch with only `removed: true` on your own reaction is always accepted.

A reaction stays in the database when its set is later marked not done or its workout is deleted. Pull leaves it out until the set is done again. Clients show a reaction only if `removed` is false and its target is present locally, and for a set only if `completedAt` is set.

### comment

A short plain-text comment on a workout. [social.md](social.md#comments) has the full rules.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `workoutId` | UUID | yes | Immutable. A workout you can see that isn't private. Your own counts. |
| `text` | string, 1 to 500 chars | yes | Immutable. Not only whitespace. |

Pull nests comments in their workout and adds `ownerId` (the author) and `createdAt` (server time). The author and the workout's owner can delete a comment. Nobody can edit one.

## Friendships and invites

These don't go through push. They change through the REST routes in [push-pull.md](push-pull.md#friendships-and-invites), and pull reports the current friend list in `owners`.

A friendship is mutual. The server stores it as two rows, one per direction, written in one transaction.

An invite is a single-use token, valid for 7 days, created by one user. Whoever accepts it becomes friends with the creator.

## Seeded exercise library

The library is read-only reference data. It doesn't sync.

- It lives in `packages/core/library/exercises.json`, generated from free-exercise-db by a script in the repo, and ships inside the app.
- The file has a top-level `"libraryVersion": <integer>`. Bump it whenever the file changes.
- Each exercise has `id`, `name`, `kind`, `equipment`, `primaryMuscles`, `secondaryMuscles`, and `sides` (`1` or `2`, and `1` if left out), its default for [per-side lifts](#per-side-lifts). The `id` is `uuidv5(NS_LIBRARY, freeExerciseDbId)`, fixed forever.
- Rules for changing it: never change or reuse an ID, never remove an entry. To hide one from the picker, add its upstream source ID to `HIDDEN_SOURCE_IDS` in `scripts/build-exercise-library.mjs` (which emits `"hidden": true`), bump `LIBRARY_VERSION`, and regenerate. Names and muscles can be fixed.
- The server doesn't hold a copy and doesn't check `exerciseId`. Checking would force a server update for every library change, and a bad ID only hurts the user who sent it.
- A friend on a newer app may log a library exercise your app doesn't have yet. Your app shows "Unknown exercise" until you update. Sets and PR badges still show.

Server-side library updates without an app release are left for later.

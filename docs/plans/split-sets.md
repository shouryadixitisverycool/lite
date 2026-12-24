# Plan: left and right sets, each with its own rest

Status: a proposal. Nothing here is built. The mocks are in the pull request. It covers #145.

## What it does

A set is one row with one weight and reps, as now. You can split it into left and right. Each side then has its own weight, reps, check, completion time and rest. An even set works as it does today.

Say you curl one arm at a time:

1. You log the left. Its rest starts, and the right is up next.
2. You log the right. Its rest starts, and the left's keeps running. The left side of the next set is up next.
3. The left's rest ends. The phone says "Left ready".

You can start with either side. The next one up is always the other side from the one you logged last.

## Decided

- Layout A: the deck shows one side at a time.
- Each side has its own check, completion time and rest.
- The first side is whichever you log first.

Two points have no answer yet, so the build uses my suggestion and keeps each in one function:

- The first split on a ×1 exercise turns its pill to ×2.
- Friends on an old app see one side until they update.

## In the deck

A small "L | R" button splits the set. It becomes two buttons, and the lit one is the side in the deck. The shelf, the rep strip, the number pad and the check all belong to that side.

- Splitting a set also splits the later sets of that exercise that have nothing logged. That turns alternating on.
- Next time, the exercise starts split if its last workout ended on a split set. There is no setting to find. The link button joins the set and the later ones again.
- After you log a side, the deck moves to the other side, on its first set that isn't logged. If that side has none left, it stays on the same side.
- Tapping L or R picks a side. You can log set 3's left before set 2's right.
- For an extra set on one side, tap "Add set" and log that side only.
- You can't join a set with one side logged. Untick it first.

The row in the list shows both sides with a check for each: "L 20 × 8 ✓  R 18 × 7". A side not logged yet has its hint in grey, from the same side last time.

A screen reader hears "Set 2, left, 20 kg, 8 reps, done" and "Set 2, right, 18 kg, 7 reps, not done" as two items. At large text the sides take two lines.

## Two rests in a small space

The side that's up next has the large time, with its letter. The other side has a small time beside it: "**L 0:48**  R 1:22". Skip, -15 s and +15 s change the large one. Tapping the small one picks that side, and the two swap.

The deck closes for a rest only while the side that's up next is resting. After the first left set the right arm is fresh, so its weight stays on screen and only the left's small time shows.

- Logging a side replaces that side's own rest and leaves the other's running.
- Logging an even set, or any set of another exercise, ends both and starts its own, as now.
- Unticking a side ends the rest it started.
- Finishing the workout ends both.

There are never more than two rests, and both belong to one exercise.

At text size 2.0 the two times stack, and the row in the deck stays in view.

## Alerts and the lock screen

Each rest gets its own notification: "Left resting" or "Left ready", with the exercise and set under it, its own running time, Stop and "+1 min". An Android notification has room for one running time, so one notification for both would show the second time standing still.

- Each side alerts once when it's ready, and the alert names the side.
- Only the side that's up next alerts again with "Rest over". Otherwise the two would alert up to four times a set.
- Stop and "+1 min" change their own side only.
- An even set has the one notification it has today.

On the phone's native side, the store and the alarm get a second slot. The phases and the button rules stay as they are. A rest saved by the version before the update stays in the first slot.

## Storage

**One row (recommended).** The fields a set has today, `weightG`, `reps` and `completedAt`, hold the side you logged first. Four new nullable fields hold the rest:

| Field | What it holds |
|---|---|
| `side` | `"left"` or `"right"`: which side `weightG`, `reps` and `completedAt` belong to. Null for an even set |
| `otherWeightG` | The other side's weight |
| `otherReps` | The other side's reps |
| `otherCompletedAt` | When you logged the other side. Null when you haven't |

Logging the right first on a set that was planned left first swaps the two. Unticking the first side while the other is done swaps them too. So `completedAt` has a value whenever a side is done.

That rule is why I moved away from the earlier `rightWeightG` and `rightReps`. With fixed sides, a set with only its right done would have no `completedAt`. An old app would call it not done, and its Finish would delete it.

I looked at two marked rows again, since each side is now logged on its own:

| | One row | Two marked rows |
|---|---|---|
| One side done, on an old app | A normal finished set | A normal finished set |
| Set counts and numbers | Already right | Every count has to pair rows |
| Volume on an old app, ×2 exercise | The first side twice, close to right | Both sides twice, about double |
| Volume record | One row | Needs the pair |
| Rests, extra sets, watch | Need a side beside the set's ID | Work with the set's ID alone |
| Deleting, moving or changing the type | One change | Two, and a second phone can end up with half |
| What an old app shows | One side | Both sides, as two sets |

Two rows are simpler for the rests. One row is simpler for all the places that count sets and add up volume, and there are more of those. An old app's double volume would also show up in friends' totals and records. So I'd keep one row.

Swapping writes all seven fields. If two phones log different sides of one set while both are offline, the later one can overwrite the earlier. One row can't avoid that without fixed sides, and logging one set on two phones offline should be rare.

## When a half-done set counts

| Where | A set with one side done |
|---|---|
| Progress in the workout | Not done until both sides are |
| Next set, and moving to the next exercise | The open side is still to do |
| Set counts in history, recaps and achievements | One set, from the first side |
| Volume | The done side's weight × reps, once |
| Records | Weight, reps and estimated 1RM from the done side. Checked again when you log the other |
| What friends see | The done side at once, the other when you log it |
| Reactions | One target for the set, from the first side |

For a set with both sides done:

- Volume is left plus right. ×1 or ×2 doesn't multiply it.
- The weight, reps and estimated 1RM records each use the better side. The volume record uses left plus right.
- Total reps count the higher side, because an even 8 on both sides counts as 8 today.

If the second side brings a record, friends can get the usual alert for it.

## Finishing with one side done

The set stays, with the side you did. Finish clears the other side's planned numbers. It drops only sets with nothing logged, as now, and its count of dropped sets leaves half-done ones out.

A finished set shows one side: "L 20 kg × 8". You can add the other in the set's sheet.

An old app's Finish keeps the set too, because `completedAt` has a value. It leaves the other side's planned numbers in the row. Every reader ignores them while `otherCompletedAt` is null.

## Watch

There is no watch app in the repo yet, only the phone's side of the protocol. A watch that knows nothing of sides still works:

- A half-done set stays in `upcoming`. Its weight and reps are those of the side that's up next.
- `setDone` logs that side. A command sent twice has the same `msgId`, so it can't log both.
- `setUndone` undoes the side logged last.
- `restEndsAt` is the rest of the side that's up next.

New optional fields name the side in `upcoming` and `setDone`, and give the other side's rest end. The watch protocol stays at version 1.

## Routines

Routines keep their sets inside one `exercises` array. An old app that saves a routine rewrites the array without fields it doesn't know. So the sides of planned sets go in a new routine field, `rightSides`, as `weekdays` did. Each item names its exercise, its set number, the left values it goes with, and the right ones. If an old app changes that set, the item no longer matches and the plan falls back to an even set.

A routine has no first side, because nothing is logged in it. Its sets hold the left.

## Old apps and old servers

| Who is behind | What happens |
|---|---|
| Your other phone has an old app | It shows the side you logged first. Editing the set changes that side. Unticking it unticks the whole set. Deleting it deletes both |
| A friend has an old app | They see the side you logged first, and that side's volume times ×1 or ×2 |
| An old app copies a split workout | The copy is even, with the first side's numbers. The original is untouched |
| An old app recomputes records | It can add or miss a badge on a split set, until an updated app recomputes it |
| The server is old | The first side syncs. The new fields wait on the phone and go out after the server updates |

- **Server release.** Needed, and it should go first. Nothing is lost if it doesn't.
- **Protocol.** The fields join `protocolVersion` 5 with #149 and #140, so there is one server release. An older server rejects fields it doesn't know, so they go in an operation of their own that needs version 5. When you log the second side, `prKinds` goes in that operation, or friends would get no alert for its record.
- **Migration.** 0010 on the server and one on the phone. Both only add nullable or defaulted columns.
- **Everyone updating first.** Not needed. By the letter of the protocol rules this is a breaking change, because an old app shows a wrong volume without knowing. I'd make the same exception as version 2 did for ×2 and keep `minProtocolVersion` at 1. Raising it would stop sync for everyone who hasn't updated.

After updating, an app pulls everything again, so it picks up the sides its old version ignored.

## Which exercises

Any exercise that counts reps. The button is in the deck for all of them except barbell and EZ bar lifts, where it's in the set's own sheet.

Timed and distance sets stay even in this version. An `otherDurationS` could follow in the same way.

Drop sets on one side can come later. A drop is its own row, so it would have `side` set and no other side. Until then a drop after a split set is even.

## Effect on ×1 and ×2

Most one-arm and dumbbell lifts in the library are ×2, so an even 20 × 8 and a split 20 × 8 and 20 × 8 have the same volume.

On a ×1 exercise they don't. Even 20 × 8 is 160 kg, and the same work split is 320 kg, which would look like a volume record. So the first split on a ×1 exercise also turns its pill to ×2, where you can see it and turn it back.

## Order of work

Three stacked pull requests:

1. Server, protocol and sync: the fields, the waiting operations, both migrations and the docs. It goes on top of #149 and #140.
2. Core: logging and finishing, volume, records, hints, copying, routines, recaps, achievements, friends, the two rests and the watch state.
3. App: the deck, the list, the set sheet, the rest strip, the notifications, the finished workout, history, the routine editor and friends. It goes on top of the smaller deck in #137 and the set types in #148.

I'd guess 6,000 to 7,000 changed lines with tests. ×2 took about 3,400 in #78 and #80, and routine weekdays took about 3,400 in #106 and #113. This reaches more screens, and the second rest adds Kotlin.

## To decide

1. Should the first split on a ×1 exercise turn it to ×2? I'd say yes.
2. Is it fine that friends on an old app see one side until they update? I'd say yes.

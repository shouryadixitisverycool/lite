# Plan: different weight and reps on each side

Status: a proposal. Nothing here is built. The mocks are in the pull request.

## What it does

A set is one row with one weight and reps, as now. You can split it into left and right, each with its own weight and reps, and join it again. An even set needs no extra taps.

- After a split set, the next set of that exercise shows both sides as its greyed hint. One tap on the check logs both.
- One check finishes the whole set, and the rest timer starts once.
- A split set is one set in every count.
- Its volume is left plus right. ×1 or ×2 doesn't multiply it.
- The weight, reps and estimated 1RM records each use the better side. The volume record uses left plus right.
- Total reps count the higher side, because an even 8 on both sides counts as 8 today.

## Layout

**A, one side at a time (recommended).** The deck stays as it is. A small "L | R" button splits the set. It then becomes two buttons, and the lit one is the side you're loading. The row in the list shows both sides.

**B, both sides at once.** The numbers become two cards, with two dumbbells in front of the shelf. You tap a card to load that side.

I recommend A. It keeps the big numbers and the 3D code as they are, and the list row above already shows the other side. B needs a second weight in the 3D scene for every kind of equipment. Its numbers are about half the size, and each split row is taller, so fewer sets fit above the deck.

### By touch, in layout A

1. Tap "L | R". Both sides start with the numbers on screen, and L is lit.
2. Load the left with the shelf, minus and plus, the rep strip or the number pad.
3. Tap R. The shelf slides to the right side's weight, with a tick. Load it the same way.
4. Tap the check from either side.

The dumbbell on screen always belongs to the lit side. A swipe doesn't change sides, because a swipe already slides the shelf. The link button joins the set and keeps the side on screen. Splitting again before you leave the set brings the other side back.

The buttons look small but take a 44 point touch. A screen reader hears "Left side, 20 kg, 8 reps, selected". At large text the row puts the sides on two lines.

## Storage

**One row with a right side (recommended).** `weightG` and `reps` hold the left side of a split set. Two new nullable fields, `rightWeightG` and `rightReps`, hold the right. A set is split when either of them has a value.

The other way is two rows with a left or right mark.

| | One row | Two marked rows |
|---|---|---|
| Set counts, set numbers | Already right | Every count needs a rule to pair rows |
| Sync and conflicts | Patches carry only changed fields, so two devices can edit different sides | One side can be deleted, moved or ticked without the other |
| Records and volume | Read two more fields | Pair the rows first. An old app multiplies each by ×2 |
| Reactions on a set | One target | Two targets |
| Watch | One item, one tap | Two items, two taps, two rests |
| Hevy import | One CSV row is one set, so nothing changes | Nothing changes |
| An old app shows | The left side only | Both sides, as two sets |
| New field, migration and protocol version | Needed | Needed too |

Two rows win only on what an old app shows.

Routines store their sets inside one `exercises` array, and an old app that saves a routine rewrites the whole array without fields it doesn't know. So the right sides of planned sets go in a new routine field, `rightSides`, as `weekdays` did. Each item names its exercise, its set number and the left values it goes with. If an old app changes that set, the item no longer matches and the plan falls back to an even set.

## Old apps and old servers

| Who is behind | What happens |
|---|---|
| Your other phone has an old app | It shows the left side only. Editing the set changes the left and leaves the right alone. Deleting the set deletes both sides |
| A friend has an old app | They see the left side, and a volume that is too low or too high, because their app multiplies the left side by ×1 or ×2 |
| An old app copies a split workout | The copy is even, with the left side's numbers. The original is untouched |
| An old app recomputes records | It can add or miss a badge on a split set, until an updated app recomputes it |
| The server is old | The rest of the set syncs. The right side waits on the phone and is sent after the server updates |

- **Server release:** yes, and it should go first. If it doesn't, nothing is lost.
- **Protocol:** `protocolVersion` 5. The right side goes in an operation of its own that needs version 5, because an older server rejects a field it doesn't know.
- **Migration:** one on the server and one on the phone. Both only add nullable or defaulted columns.
- **Everyone updating first:** no. By the letter of the protocol rules this is a breaking change, because an old app shows a wrong volume without knowing. I'd make the same exception as version 2 did for ×2 and keep `minProtocolVersion` at 1. Raising it would stop sync for everyone who hasn't updated, and no logged number is lost.
- **Watch:** two new optional fields and no new watch version. A tap only names the set, so the phone logs both sides even if a watch build shows one.

After updating, an app pulls everything again, so it picks up right sides its old version ignored.

## Which exercises

Any exercise that counts reps: dumbbells, one-arm cables, one-leg machines, kettlebells, and one-leg bodyweight lifts with reps only. The button is in the deck for all of these. For a barbell or EZ bar it's in the set's own sheet, since a different weight per side is rare there.

Timed and distance sets stay even in this version. A side plank could get a `rightDurationS` later in the same way, with its own protocol version.

## Effect on ×1 and ×2

Most one-arm and dumbbell lifts in the library are ×2, so an even 20 × 8 and a split 20 × 8 and 20 × 8 have the same volume.

On a ×1 exercise they don't. Even 20 × 8 is 160 kg, and the same work split is 320 kg, which would look like a volume record. I suggest that the first split on a ×1 exercise also turns its pill to ×2, where you can see it and turn it back.

## Size

Three pull requests, in this order. It builds on #136.

1. Server, protocol and sync: the fields, the waiting operations, both migrations and the docs.
2. Core: volume, records, hints, copying a workout, routines, recaps, achievements, friends and the watch state.
3. App: the deck, the list, the set sheet, the finished workout, history, the routine editor and friends.

This is a large change, somewhere near 5,000 to 6,000 lines with tests. That comes from similar work here: ×2 took about 3,400 changed lines in #78 and #80, and routine weekdays took about 3,400 in #106 and #113. Split sets reach more screens. Layout B adds the 3D work on top.

## To decide

1. Layout A or B?
2. Should the first split on a ×1 exercise turn it to ×2?
3. Is it fine that friends on an old app see only the left side until they update?

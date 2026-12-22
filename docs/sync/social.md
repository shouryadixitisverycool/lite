# Reactions, comments and private workouts

Part of the [sync protocol](../sync-protocol.md). Added in protocol version 3.

Earlier drafts said "no comment threads" and "only the workout's owner sees reactions". Both decisions changed on 2026-12-22. This page is the current rule.

## The one rule

**You see the reactions and comments on a workout if and only if you can see the workout.**

You can see a workout if it's yours, or if its owner is your friend and it isn't private or deleted. Nothing else counts. Your friendship with the person who wrote the comment doesn't matter in either direction.

## Who sees what

Ben owns the workout. Ana and Cal are both friends of Ben. Dee is Ana's friend and not Ben's.

| Situation | Ben | Ana, who wrote the comment | Cal | Dee |
|---|---|---|---|---|
| Ana comments on Ben's workout | Sees it | Sees it | Sees it, even if Cal and Ana aren't friends | Nothing |
| Ana and Cal unfriend each other | No change | No change | No change | Nothing |
| Ana and Ben unfriend each other | Ana's comments and reactions are gone | Everything of Ben's is gone | Ana's comments and reactions are gone | Nothing |
| Cal and Ben unfriend each other | No change to Ana's | No change | Everything of Ben's is gone, with Ana's comments on it | Nothing |
| Cal becomes Ben's friend later | No change | No change | Gets all of Ben's visible workouts with everything on them | Nothing |
| Ben makes the workout private | Still sees all of it | Workout and comments are gone | Same | Nothing |
| Ben makes it visible again | No change | Workout and everything on it come back | Same | Nothing |

### What you learn about someone who isn't your friend

If Ana and Cal aren't friends and both react to Ben's workout, Cal gets exactly this about Ana:

- Ana's user ID and display name.
- For each of Ana's reactions and comments on workouts Cal can see: its ID, the workout and set it's on, the emoji or the text, and the server times.

Cal gets nothing else. Ana isn't in Cal's `owners`, has no cursor entry, sends Cal no live message, and doesn't appear on Cal's friends screen, leaderboards or comparisons. Cal learns nothing about Ana's workouts, unit, friends or activity elsewhere. The user ID opens nothing, because every route and every push checks friendship.

A display name is needed to show who reacted. By reacting, you show your name to the workout owner's friends. That's the trade this feature makes.

## Reactions

`reaction` changes in two ways. The rest of [its rules](data-model.md#reaction) stay.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `workoutId` | UUID | yes | Immutable |
| `setId` | UUID or null | | Immutable. A completed set in that workout. Missing or `null` means the whole workout. |
| `emoji` | string | | One of 👏 🔥 💪 ❤️ 😂 🤯. Default 👏. |
| `removed` | boolean | | Default `false` |

One person has at most one reaction per set and one per workout. The ID enforces it:

- Set: `uuidv5(NS_REACTION, reactorUserId + ":" + setId)`, unchanged.
- Workout: `uuidv5(NS_REACTION, reactorUserId + ":workout:" + workoutId)`. The server recomputes this one and rejects any other ID with `invalid`.

Picking another emoji patches the same row. Rows from before this change read as 👏. You can't react to your own workout or set.

The server only accepts the six emoji, so a reaction can't carry free text. A later server may accept more. An app that gets an emoji it doesn't know shows it as it is if it looks like one emoji: at most 16 UTF-16 units, no letters, digits, spaces or control characters. Anything else shows as 👏.

## Comments

A new entity, `comment`.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `workoutId` | UUID | yes | Immutable. A workout you can see that isn't private. Your own counts. |
| `text` | string, 1 to 500 chars | yes | Immutable. Plain text. Not only whitespace. |

Pull also returns `targetOwnerId`, `createdAt` and `updatedAt`. `createdAt` is server time, so a phone with a wrong clock can't put a comment in the future. A comment written offline gets the time it reached the server.

- The ID is a UUIDv7 from the author's device.
- There is no editing. Delete it and write another.
- `delete` is allowed for the comment's author and for the workout's owner. It's the one case where someone other than the row's owner may write it. Anyone else gets `forbidden`. Deleting is final, and the server blanks the text.
- One person can write at most 100 comments on one workout, counting deleted ones. The next is rejected with `invalid`. Unfriending removes everything someone wrote, so this only has to stop a runaway client.

## Private workouts

`workout` gets `private`, a boolean, default `false`. It can be set on create and patched at any time. Only the owner's devices ever receive `true`.

While a workout is private, the server:

- never sends it, its entries, its sets, or any reaction or comment on it to anyone but the owner.
- sends friends no `changed` message for a push that only touches it, and doesn't move the `rev` that friends see. Otherwise a friend could watch you train by watching the counter.
- rejects new reactions and comments on it with `invalid` and the same message as for a deleted workout. That includes the owner's own comments, since nobody else could read them. Reactions and comments from before stay visible to the owner.

**Turning it on** sends friends a workout tombstone. Their phones delete the workout, its children, and the reactions and comments on it.

**Turning it off** sends the workout again as a changed row, and restamps the reactions and comments on it so they come back too.

**A workout that was never visible leaves no trace.** Friends get no tombstone for it, not even when it's deleted. A UUIDv7 ID contains its creation time, so a tombstone alone would say when you trained.

**Custom exercises.** Friends used to get all of yours. Now they get one once a workout they can see has a completed set of it. Otherwise the name of an exercise used only in a private workout would leak. If that workout later goes private, phones that already have the exercise keep its definition. No screen shows it without a workout.

### In your own app

A private workout counts in your history, streaks, stats and PRs like any other. Marking it private doesn't change `prKinds`. So a friend may see no PR badge on a lift that beats everything they can see, because a private one beat it. We accept that.

**Leaderboards and comparisons leave out private workouts, on your own phone too.** Every phone works out the board from its own rows, so friends can't count your private workouts. If your phone did, you'd each see a different ranking.

### Offline

Ops go out in order and a long outbox takes several pushes. Say you log a workout offline, then mark it private. If the create went out first as visible, friends could pull it before the patch arrived. So when `core` sets `private: true`, it also rewrites that workout's pending `workout` ops to say `private: true`, in the same transaction, and then appends the patch as usual. This is the one exception to "never edit pending ops". It's safe if the op is already in flight, because a retry has the same `opId` and the patch still follows.

What can't be enforced: a phone that's offline keeps its copy until it next syncs, the same as for unfriending.

## How it travels

Reactions used to travel in the reactor's stream, stamped with the reactor's `rev`. That can't work for a group: Cal has no cursor for Ana.

Now reactions and comments travel in the **workout owner's** stream. Cal already pulls Ben's stream, so Ben's friends get them, a new friend's first pull includes them, and dropping Ben from `owners` drops them. The visibility rule falls out of the cursor we already have.

### Push

Writing a reaction or comment takes the next `rev` of the author, as every push does, and also the next `rev` of the workout's owner. The row is stamped with both. `rev` is the author's. `target_rev` is the owner's, and it orders the row in the owner's stream.

The push locks the `sync_state` rows of the author and of every friend whose workouts it touches, in user ID order in one statement, before it loads anything it checks. Accepting an invite and unfriending lock the same way, so there is no deadlock. The lock also means a reaction and a "make private" on the same workout can't pass each other.

### Two counters

`sync_state` gets `friend_rev`: the owner's `rev` at their last change a friend could see. A friend's pull uses `friend_rev` as the tip for that owner. Your own pull still uses `rev`.

`workouts` gets `friend_rev`, the workout's place in the stream friends read:

| Change | `workouts.friend_rev` |
|---|---|
| Any change while visible | The new `rev` |
| Goes private or is deleted while visible | The new `rev`. This is the tombstone, and it stays there. |
| Any change while hidden | Unchanged. `NULL` if it was never visible. |
| Becomes visible | The new `rev` |

A trigger on `workouts` keeps this, so no write path can forget it. `custom_exercises.friend_rev` is `NULL` until the exercise is first shared.

### Friendship start

`friendships` gets `since_rev`, the friend's `rev` when the friendship began. Friends get tombstones only above it, so you never hear about something that went away before you were friends.

A cursor entry for a friend that's older than `since_rev` comes from an earlier friendship with the same person. The device missed the unfriending, and may hold rows whose tombstones it will never get. The server answers with `reset: true`. A first pull that's still part-way through also has a cursor below `since_rev`, so the server marks that case in the cursor.

### Pull

For clients on version 3:

- `workouts[].private` on every workout. Always `false` on a friend's.
- `reactions[]` holds set and workout reactions, with `emoji` and a nullable `setId`.
- `comments[]` is new.
- `people[]` is new: `{userId, displayName}` for each author of a reaction or comment on this page. Clients store it apart from `owners`, use the `owners` name when there is one, and drop people who have no rows left. If a non-friend changes their name, you see it when their next reaction or comment arrives.
- A removed reaction or deleted comment is a tombstone in `deleted`, `{entity: "reaction" | "comment", id, ownerId}`. `ownerId` is the workout's owner, because the row belongs to that stream.

Clients on versions 1 and 2 can't store a reaction without a `setId`, and they delete rows from people who aren't in `owners`. So the server keeps giving them what they had: set reactions only, in the reactor's stream, to the reactor and the workout's owner. They get no comments. Private workouts are hidden from friends whatever version anyone runs.

### Applying a page

- A workout tombstone also deletes the reactions and comments on that workout.
- "Delete every local row whose owner isn't in `owners`" uses `targetOwnerId` for reactions and comments.

### Live

After a push commits, `changed` goes to:

- the author's other devices, as before.
- the author's friends, only if the push changed something friends can see.
- for a reaction or comment, the workout owner's devices and the owner's friends, with `owner` set to the workout's owner. It never names the author.

An unfriending that removed reactions or comments nudges each side's remaining friends too.

## Unread activity

The app shows one list of reactions and comments on your workouts. What you've seen is one server timestamp stored on the device and never synced. An item is unread if it's newer. Writes to one owner's stream are serialized, so a later arrival never has an earlier time. The first full sync on a phone sets the marker to that page's `serverTime`, so old items don't show up as unread.

## Is this breaking?

No. `protocolVersion` goes to 3 and `minProtocolVersion` stays. By the [rule](../sync-protocol.md#what-bumps-which-number), an old client must not write wrong data or show wrong data without knowing:

- An old app shows your own private workout without a mark. The server still hides it from friends.
- An old app toggling a reaction patches only `removed`, so the emoji stays.
- An old app shows 👏 for every set reaction, and no workout reactions or comments. It shows less, not something false.

**Rolling the server back** to a version before this one is safe for the data but not for privacy. The old server doesn't know the `private` column and would send private workouts to friends. Don't roll back once someone has used it.

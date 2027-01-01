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

Cal gets nothing else. Ana isn't in Cal's `owners`, has no cursor entry, sends Cal no live message, and doesn't appear on Cal's friends screen, leaderboards or comparisons. Cal learns nothing about Ana's workouts, unit, friends or activity elsewhere. The user ID opens no data, because every route and every push checks friendship. [Known limits](#known-limits) has one exception about imported workouts.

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
- Workout: `uuidv5(NS_REACTION, reactorUserId + ":workout:" + workoutId)`.

The server recomputes the ID when a reaction is created and rejects any other with `invalid`. Every released app already sends the right one.

Picking another emoji patches the same row. Rows from before this change read as 👏. You can't react to your own workout or set.

The server only accepts the six emoji, so a reaction can't carry free text. A later server may accept more. An app that gets an emoji it doesn't know shows it as it is if it's at most 16 UTF-16 units and made only of characters from the main emoji and symbol blocks, listed in `packages/core/src/protocol/reactions.ts`. Anything else shows as 👏, so a reaction can never put text on screen.

## Comments

A new entity, `comment`.

| Field | Type | Req. | Notes |
|---|---|---|---|
| `workoutId` | UUID | yes | Immutable. A workout you can see that isn't private. Your own counts. |
| `text` | string, 1 to 500 chars | yes | Immutable. Plain text. Not only whitespace. |

Pull also returns the author's `ownerId` and `createdAt`. `createdAt` is server time, so a phone with a wrong clock can't put a comment in the future. A comment written offline gets the time it reached the server.

- The ID is a UUIDv7 from the author's device.
- There is no editing. Delete it and write another.
- `delete` is allowed for the comment's author and for the workout's owner. It's the one case where someone other than the row's owner may write it. Anyone else gets `forbidden`. Deleting is final, and the server blanks the text.
- One person can write at most 50 comments on one workout, counting deleted ones. The next is rejected with `invalid`. Unfriending removes everything someone wrote, so this only has to stop a runaway client.
- If the server rejects a new comment with `forbidden` or `invalid`, usually the workout went private, was deleted, or the friendship ended before the comment arrived. The app deletes its copy and tells the author it wasn't posted, because they'd notice losing what they typed. The same goes for comments still waiting to sync when the app learns that the workout was deleted. A rejected reaction still disappears without a message. A rejected delete leaves the comment where it is.

## Private workouts

`workout` gets `private`, a boolean, default `false`. It can be set on create and patched at any time. Only the owner's devices ever receive `true`.

While a workout is private, the server:

- never sends it, its entries, its sets, or any reaction or comment on it to anyone but the owner.
- sends friends no `changed` message for a push that only touches it, and doesn't move the counter that friends see. Otherwise a friend could watch you train by watching the counter.
- sends friends no [push alert](../push-notifications.md#when-an-alert-goes-out) for it, not even one queued while it was still shared.
- rejects new reactions and comments on it. That includes the owner's own comments, since nobody else could read them. Ones from before stay visible to the owner.

**Turning it on** sends friends a workout tombstone. Their phones delete the workout, its children, and the reactions and comments on it.

**Turning it off** sends the workout again with everything on it.

**A workout that was never visible leaves no trace.** Friends get no tombstone for it, not even when it's deleted. A UUIDv7 ID contains its creation time, so a tombstone alone would say when you trained.

**Custom exercises.** Friends used to get all of yours. Now they get one only with a workout they can see that has a completed set of it, on every client version. Otherwise the name of an exercise used only in a private workout would leak. If the workout goes private later, phones that already have the exercise keep its definition, but no screen shows it without a workout. A friend you add after that never gets it.

### The default

`profile.privateByDefault` says how new workouts start: `false` for friends, which is the default, or `true` for only you. It syncs to your other devices. Only you ever get it, and changing it doesn't move the counter friends see.

- When it's `true`, `core` puts `private: true` in the op that creates the workout, for an empty one, one from a routine and a copied one. It's never visible first and hidden after.
- When a create doesn't say `private`, the server uses the default. That covers an older app, a new phone and a phone that was offline when you changed it. The phone learns it from its next pull.
- So `core` leaves `private` out when its copy of the default is `false`. It sends `false` only when you say so, by sharing a workout or by finishing with Friends after holding Finish. A choice like that is sent, `true` or `false`, even if the phone already shows the workout that way, because the server may have something else.
- Changing it touches no workout that exists. If a phone starts a workout offline and you turn "Only me" on elsewhere before it syncs, that workout is private.
- Imports (`source: "hevy"`) don't follow it.
- A server older than version 5 can't store it. The change waits in the outbox, and that phone's new workouts are private anyway, because `private` is from version 3. Your other phones don't know until the server is updated.

### In your own app

A private workout counts in your history, streaks, stats and PRs like any other. Marking it private doesn't change `prKinds`. So a friend may see no PR badge on a lift that beats everything they can see, because a private one beat it. Deleting that private workout can give the visible lift its badge. We accept that hint.

**Leaderboards and comparisons leave out private workouts, on your own phone too.** Every phone works out the board from its own rows, so friends can't count your private workouts. If your phone did, you'd each see a different ranking. The [group recap](../achievements.md#recaps) follows the same rule. Your own recap and achievements count them.

### Offline

Ops go out in order, and a long outbox takes several pushes. Say you log sets offline and then mark the workout private. If the patch waited its turn at the end, friends could pull those sets before it arrived.

So when `core` sets `private: true`, in one transaction it:

1. puts the `private: true` patch at the front of the outbox. It depends on nothing else there.
2. if the workout's create is still pending, adds `private: true` to it and moves it to the front, before the patch.
3. changes any `private: false` in that workout's pending ops to `true`, so an older toggle can't undo the new one.

This is the one exception to "never reorder, merge or edit pending ops". It's safe if an op is already in flight. A retry has the same `opId`, and the patch still follows. If a visible create was already on its way when you marked the workout private, friends may see it until the patch lands, like any workout you hide after sharing. Setting `private: false` is an ordinary patch at the end.

A comment you wrote on your own workout offline, before hiding it, now reaches the server after the patch and is rejected, even if you show the workout again later. The app gives you the text back, as for any comment that wasn't posted.

## How it travels

Reactions used to travel in the reactor's stream, stamped with the reactor's `rev`. That can't work for a group: Cal has no cursor for Ana.

Now reactions and comments are **part of the workout**, like its entries and sets. Pull sends a workout whole, with everything on it, and the phone replaces its copy. So the visibility rule needs no code of its own: whoever gets the workout gets what's on it, and whoever loses the workout loses all of it. A removed reaction or deleted comment is just missing from the next copy, so it needs no tombstone.

The cost is sending the workout again when someone reacts. That's at most a few KiB, the same as when a set changes.

### Two counters

`sync_state` gets `friend_rev`, a second counter per user. It goes up by one for each push that changes something friends can see (an [unfriending](#unfriending) can take more). A friend's pull uses it as the tip for that owner, whatever protocol version the friend's app speaks. Your own pull still uses `rev`.

It has to be a separate count. If it copied `rev`, a jump from 100 to 126 would tell friends about 25 hidden pushes.

These move the owner's `friend_rev`:

- a change to a visible workout, including a reaction or comment on it by anyone.
- a workout becoming visible, going private, or being deleted while visible.
- creating or editing a custom exercise that a visible workout uses.

Routines, body weight, exercise notes, exercise settings, inbox marks, the profile, a new friendship and anything on a hidden workout don't. A display name doesn't need it, because `owners` is in every response. Reacting doesn't move the reactor's own `friend_rev`, so Dee can't tell that Ana reacted.

`workouts` gets `friend_rev`, the workout's place in the stream friends read:

| Change | `workouts.friend_rev` |
|---|---|
| Any change while visible | The owner's new `friend_rev` |
| Goes private or is deleted while visible | The owner's new `friend_rev`. This is the tombstone, and it stays there. |
| Any change while hidden | Unchanged. `NULL` if it was never visible. |
| Becomes visible | The owner's new `friend_rev` |

The server compares the workout before and after the whole push, not after each op. A workout created visible and made private in one push was never visible to anyone, so it gets no tombstone.

### Push

A push that adds, changes or removes a reaction or comment takes the next `rev` of the person pushing and of the workout's owner, and bumps the workout like a set does. If the workout is hidden, only the owner's `rev` moves. It does not change the workout's `updatedAt`, or a clap on an abandoned workout would show its owner as training now.

The push locks the `sync_state` rows of the person pushing and of every friend whose workouts it touches, in user ID order in one statement, before it loads anything it checks. To know whom to lock, it first looks up who owns the workouts that the reaction and comment ops name, including through an existing reaction or comment. Ownership never changes, so that read needs no lock. Friendship, `private` and `deleted` are all checked under the locks. If a workout's owner turns out not to be locked, because the friendship or the workout appeared in between, the push starts over. Accepting an invite and unfriending lock the same way, so there is no deadlock. A reaction and a "make private" on the same workout can't pass each other.

A reaction or comment on a workout you can't see is `forbidden`, with one message. It's the same whether the workout is private, deleted, someone else's, or doesn't exist.

Taking something back always works. A patch that sets only `removed: true` on your own reaction is accepted whatever state the workout or the set is in. So is deleting a comment you may delete. Otherwise something you removed would return when the workout is shown again or the set is ticked again.

### Friendship start

`friendships` gets `since_rev`, the friend's `friend_rev` when the friendship began. Accepting an invite and registering with someone's code both set it. Friends get tombstones only above it, so you never hear about something that went away before you were friends.

Two people can unfriend and become friends again while a phone is offline. That phone may hold rows whose tombstones it will never get. Both sides detect this with the same value, the friendship's start time:

- The cursor stores it for each friend: `"s": {"<friendUserId>": <ms>}`. If it doesn't match, the cursor entry is from an earlier friendship. For version 3 the server starts that friend from 0. For versions 1 and 2 it answers `reset: true`. The check comes before the fast path.
- A version 3 client compares each friend's `friendsSince` with the one it stored. If it changed, the client deletes that friend's rows before it applies the page. This also covers a phone that lost its cursor in an app update.

A friend with no entry in the cursor is new, not a mismatch. Friendships from before the migration have `since_rev = NULL` and no `s`, so cursors that phones already hold stay valid.

### Unfriending

In the same transaction that ends the friendship, the server sets `removed` on every reaction and deletes every comment that either person wrote on the other's workouts. It bumps those workouts and their owner's counters, so each side's other friends get them again without the ex-friend's rows. A hidden workout moves only the owner's `rev`. None of it comes back if the two become friends again.

Someone may have reacted to hundreds of workouts, and pull never splits one counter value across pages. So the bump uses a new value for every 20 workouts, on both counters.

### Pull

For clients on version 3, each of `workouts[]` has:

- `private`. Always `false` on a friend's.
- `reactions`: `{id, ownerId, setId, emoji, updatedAt}` for each active one. A reaction on a set is left out unless the set is done and in this copy.
- `comments`: `{id, ownerId, text, createdAt}`, by `createdAt`, then `id`.

The page also has `people`: `{userId, displayName}` for each author on it. Every version 3 page has the key, even when nothing changed, and a client rejects a page without it. Clients store it apart from `owners`, use the `owners` name when there is one, and drop people who have no rows left. If a non-friend changes their name, you see it the next time a workout they wrote on is sent.

The top-level `reactions` list is always empty for version 3.

Reactions, comments and custom exercises count toward the page's `limit`.

**Custom exercises.** With a friend's workouts, the server sends the owner's custom exercises that the entries in this copy use. It never sends someone else's, even if an entry names one. An edit also has to reach friends who already have the workout, and so does an exercise that arrives after a workout using it. So `custom_exercises` gets a `friend_rev`. Creating or editing one while a visible workout has a completed set of it stamps it. A friend's pull sends exercises above the cursor that are still used that way.

**Versions 1 and 2** can't store a reaction without a `setId`, and they delete rows from people who aren't in `owners`. The server keeps giving them the top-level `reactions` list: your own set reactions on friends' sets as before, and with each of your workouts, all your friends' set reactions on it, removed ones included. If a friend's workout is hidden, your own reactions on it aren't sent. A phone that first syncs while it's hidden gets them only after an app update, or when you react again. They get no `private`, comments or `people`. Everything about hidden workouts, `friend_rev`, tombstones and custom exercises applies to them in full.

### Applying a page

- Reactions and comments follow the same [pending-op rules](push-pull.md#pending-ops-win-locally) as sets. A pending delete keeps the row deleted, a field with a pending change keeps the local value, and a local row missing from the copy is deleted unless it has a pending op or `sync_error = 1`.
- A workout tombstone deletes the reactions and comments on it. A pending reaction or comment never keeps a friend's workout alive, through a tombstone or a reset.
- "Delete every local row whose owner isn't in `owners`" goes by the workout's owner for reactions and comments, not the author.

### Live

After a push commits, `changed` goes to:

- the author's other devices, as before.
- the author's friends, only if the push moved the author's `friend_rev` or changed their display name.
- for a reaction or comment, the workout owner's devices, and the owner's friends if the workout is visible. `owner` is the workout's owner. It never names the author.

An unfriending that removed something nudges each side's remaining friends too.

## Unread activity

The app shows one list of notifications, and works it out from what the phone has. What you've seen is one server timestamp, the [inbox mark](data-model.md#inboxmark) with the key `all`, which syncs between your phones. An item is unread if it's newer. Pushes to one owner's workouts are serialized, so a later arrival never has an earlier time. When the first full sync ends on a phone, everything it brought counts as read, unless the mark says you hadn't got that far.

## Migration

One migration adds the columns and tables. Workout reactions get their own table, because the previous release can't read a `reactions` row without a `set_id`.

- `friend_rev` on `sync_state`, `workouts` and `custom_exercises` starts equal to `rev`, so cursors that phones already hold stay valid.
- New accounts start at `friend_rev = 1`.
- `friendships.since_rev` starts as `NULL`, so existing friends still get every tombstone they're owed.
- A version 1 or 2 phone that hadn't pulled a reaction made before the migration gets it when that workout next changes, or when the app updates.
- Existing set reactions become visible to all of the workout owner's friends. They were made when only the owner could see them. We accept that for claps on PR sets.

**Rolling the server back** to a version before this one is safe for the data but not for privacy. The old server doesn't know the `private` column and would send private workouts to friends. Don't roll back once someone has used it. It also doesn't move `friend_rev`, so friends miss what was logged or deleted in the meantime. If you did roll back, then after upgrading again, stop the server and run this. Every phone does a full resync.

```sql
UPDATE workouts w SET friend_rev = s.friend_rev FROM sync_state s
WHERE s.user_id = w.owner_id AND w.friend_rev IS NULL AND NOT w.private AND NOT w.deleted;
UPDATE server_meta SET epoch = gen_random_uuid();
```

**Restoring a backup** taken before a workout was made private makes it visible again. Check with the group after a restore.

## Known limits

- A phone that's offline keeps its copy until it next syncs, the same as for unfriending.
- IDs of imported Hevy workouts are a hash of the owner's user ID, the start time and the title. IDs of imported custom exercises are a hash of the user ID and the name. Someone with an account on the server who knows the user ID and guesses the rest exactly can test whether that row exists, because creating a row with a taken ID fails. They learn nothing else. This was already true for friends. Now it's also true for people who share a friend, since they learn the user ID. A secret salt in import IDs would close it, but it would break "importing twice changes nothing" for everyone who has already imported.

## Is this breaking?

No. `protocolVersion` goes to 3 and `minProtocolVersion` stays. By the [rule](../sync-protocol.md#what-bumps-which-number), an old client must not write wrong data or show wrong data without knowing:

- An old app shows your own private workout without a mark. The server still hides it from friends.
- An old app toggling a reaction patches only `removed`, so the emoji stays.
- An old app shows 👏 for every set reaction, and no workout reactions or comments. It shows less, not something false.

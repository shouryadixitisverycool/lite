# Face picker: how a look is saved and shared

This is a plan. None of the server, sync or SQLite work below is built. The mocks in `apps/mobile/src/look` keep a look in memory and forget it.

It was written against protocol 4, SQLite schema 7 and server migration 7. Other open branches may take the next numbers first. If so, this work moves up by one.

## The data

A look is one short string on the profile:

```
"look": "1030010000000033333333"
```

The first character is the format version. The other 21 are one base-36 digit each, always in the same order: body, skin, head shape, hair, hair colour, eyes, eye colour, brows, nose, mouth, beard, glasses, marks, then eight sizes and positions. `apps/mobile/src/look/look.ts` has the order.

`null` means the person never picked.

One string beats 21 columns because nobody edits half a face on two phones and expects a merge. The last save wins, whole. It also means that adding a hairstyle never needs a server update.

Three rules keep old and new apps drawing the same person:

- New fields go on the end, and new parts go on the end of their list. Nothing is reordered or removed.
- A missing field, or a part number the app doesn't know, draws as the usual one for that field. The rest of the face still shows.
- When an older app edits a look from a newer one, it keeps the characters it didn't change, including any after the ones it knows. The mock's `encodeLook` doesn't do this yet.

If the first character isn't one the app knows, the person draws as if they never picked.

## Protocol 5

| Where | Change |
|---|---|
| `PullProfile.look` | `string \| null`. Your own look. |
| `PullOwner.look` | `string \| null`. Yours and each friend's. |
| `ProfilePatch.look` | `string \| null`. `null` clears it. |

`PROTOCOL_VERSION` becomes 5. `minProtocolVersion` stays 1 and the app's `MIN_SERVER_PROTOCOL_VERSION` stays 3. A new `LOOK_PROTOCOL_VERSION = 5` marks the ops that have to wait.

`owners` goes out with every pull page, so size matters there. A look adds about 34 bytes per person before compression. Ten friends is about 340 bytes a page.

`people`, the names of commenters you aren't friends with, doesn't get a look. A look can include skin colour, so it goes to friends and nobody else. This matches how names in `people` are already kept apart from `owners`.

Changing your look sends the same live `changed` message to friends that changing your name does.

## Limits

The server checks the shape and nothing else: a string that matches `^[0-9a-z]{1,64}$`, or `null`. Anything else is `invalid`. It doesn't know what the digits mean, so it can't reject a part that a newer app added. 64 characters leaves room for 42 more fields.

The app treats the string as untrusted. `decodeLook` turns any input into a face that can be drawn, or `null`.

## Server

`0008_profile_look.sql`:

```sql
-- How someone's figure looks. NULL means they never picked.
-- Only adds a nullable column, so the previous release keeps working against
-- this schema.
ALTER TABLE profiles
  ADD COLUMN look text
  CHECK (look ~ '^[0-9a-z]{1,64}$');
```

Then:

- `push.go`: a `look` case in the profile patch. The flag that tells friends about a new name covers a new look too.
- `pull.go`: `look` in the two `owners` queries and in the profile row.
- `types.go`: the field on `Profile` and `Owner`, sent as `null` when empty rather than left out.
- `docs/sync/`: `data-model.md`, `push-pull.md`, `social.md`, `server.md`, and the line in `sync-protocol.md` that says `routine.weekdays` is the only field that waits.

## Phone

SQLite migration 8:

```sql
ALTER TABLE profiles ADD COLUMN look TEXT;
ALTER TABLE owners ADD COLUMN look TEXT;
```

- `patchProfile` queues `look` as an op of its own with `min_protocol` 5, as weekdays do. If someone changes their name and look together, that is two ops, so an older server still gets the name.
- Saving a look removes any earlier look op that hasn't been sent. Otherwise ten edits against an old server would leave ten waiting.
- A pull doesn't overwrite `look` while an op for it is waiting, the same as other profile fields.
- The check on `owners` in `sync/engine.ts` must accept an owner with no `look`, because a version 4 server won't send one. A missing field leaves the saved value alone. `null` clears it.
- Saving happens on Done, not on each tap. Closing the app halfway through loses the face being made.

## Old and new together

| App | Server | What happens |
|---|---|---|
| New | New | It works. |
| New | Old, protocol 4 | You can make a face and see it on your own phone. It waits in the outbox, and Settings counts it as a change waiting. Friends draw as if they never picked. When the server updates, the app does a full pull, then sends it. |
| Old | New | The old app ignores `look` and draws what it draws today. It can't erase a look, because patches only carry the fields they change. |
| Old, then updated | New | The version goes up, so the app does a full pull and gets every look it skipped. |
| New | Rolled back to 4 | The column stays in the database, and phones keep the looks they have. |

One case loses a look: a server restored from a backup made before the look was saved. The app takes the server's copy, as it does with everything else in the profile.

## People who never picked

They get a plain figure in their own colour with no face, hair or skin tone. The app shouldn't guess any of those for someone.

The body still has to be something. The two bodies share the same triangles, so the app can draw one halfway between them. I'd use that instead of giving people one of the two at random. The mocks don't have it yet.

An old account finds the picker in two places: a card on Home that goes away for good once it's closed or used, and "Change look" in Settings. Closing the card is remembered on that phone only, so it needs no sync.

## Tests to write with it

- Core: encode and decode with a longer string, an unknown part, an unknown version and junk.
- Sync suite: the weekdays cases, repeated for `look`. These are a held op, a server upgrade, a downgrade, a name and look saved together, several looks saved while waiting, and an owner without the field.
- Server: a valid look, `null`, 65 characters, capitals, a number instead of a string, a friend receiving it, a stranger in `people` not receiving it.
- Migration 8 on a database made by schema 7, and the previous server release against migration 0008.

## Order of work

1. Server and protocol, released first.
2. Core and SQLite.
3. The picker in onboarding and Settings, then the Home card.

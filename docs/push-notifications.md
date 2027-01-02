# Push notifications

Alerts on Android phones when lite is closed. They're optional: a server without Firebase files runs as before. [deploy/README.md](../deploy/README.md#notifications) has the setup steps.

iOS has no alerts. Apple only allows push with a paid developer account ($99 a year), and [we don't have one](ARCHITECTURE.md#what-the-devices-mean).

## When an alert goes out

| Category | Who gets it | Sent | Too old after |
|---|---|---|---|
| `friendStarted` | All friends | 1 minute after the server hears of it, if the workout is still running | 15 minutes from the start |
| `friendPr` | All friends | 5 minutes after the server hears of the first PR, one alert for all of them | 1 hour from the newest PR set |
| `friendFinished` | All friends | At once, if the workout has a completed set | 1 hour from the finish |
| `reaction` | The workout's owner | After 30 seconds, if the reaction is still there | 24 hours |
| `comment` | The workout's owner | After 30 seconds, if the comment is still there | 24 hours |
| `answer` | Friends of the owner who commented before | After 30 seconds, if the comment is still there | 24 hours |
| `joined` | Whoever made the invite | At once, when someone accepts it or signs up with it | 24 hours |

- **Once per workout.** Each category about a workout except `comment` and `answer` alerts at most once per workout, and a reaction at most once per friend and workout. A reaction can be to a set or to the whole workout. Training can buzz a friend three times per workout at most.
- **Comments share a slot.** The server sends one alert per comment. The phone shows one per friend and workout, so another comment from Sam replaces Sam's last alert, without a second buzz while that one is still showing.
- **Answers.** A comment by the workout's owner counts too. Someone hears of a comment only if theirs is older, still there, and they're still friends with the workout's owner. They don't have to be friends with whoever wrote it, because [they can read it anyway](sync/social.md#who-sees-what).
- **Accepted invites.** Whoever accepts hears nothing, because they were just in the app. If the friendship ends and starts again within 90 days, the same person accepting again alerts nobody. The exception is a friendship that ended before the first alert was sent.
- **PR, then finish.** Finishing while a PR alert is held sends one alert, "Sam finished a workout and hit a PR". A friend who turned off one of the two gets the other.
- **The hold catches mistakes.** A workout discarded within the minute, or a mistyped PR undone within five, alerts nobody.
- **Old news is dropped.** Someone who trained offline and syncs hours later hasn't "just started". After an outage, the server sends only what is still fresh.
- **Not from history.** A Hevy import never alerts. A recompute changes only `prKinds`, so the server can tell it from a set just logged or corrected. A PR added to an old workout doesn't count, because the set was completed after the workout finished. Correcting a set logged before the finish still counts for an hour after you logged it, and so does adding the other side of a [split set](sync/data-model.md#split-sets). Correcting that side counts from when you logged it, and a side added after the finish never alerts.
- **Private workouts stay quiet.** Friends hear nothing about a [private workout](sync/social.md#private-workouts), even if it was still shared when the alert was queued. Sharing it again doesn't bring back an alert that was dropped. The owner still hears of a reaction made before the workout went private, but not of a comment, because whoever wrote it can no longer see the workout. For the same reason nobody hears of an answer.
- **Only what the app knows.** The app names the categories it can show when it sends its token. A phone gets no others, so server and app can update in any order. An app that leaves the list out is an older one, and gets the first five in the table. An empty list gets none.
- **Checked when sent.** Right before every attempt the server checks that the event is still true and that the friend may still see the workout. A deleted or private workout, a deleted comment, an ended friendship, a signed-out device or a category turned off meanwhile means no alert.
- **Never to yourself.** None of your own devices hear about what you did.

A phone that's off gets an alert when it's back, if that's within 30 minutes for `friendStarted`, 24 hours for `reaction`, `comment`, `answer` and `joined`, and 12 hours for the others.

Ages come from the phone's clock, like almost every time in lite. A comment's age counts from when it reached the server, like its `createdAt`, and an invite's from when it was accepted. A phone whose clock is more than 10 minutes fast causes no alerts, and one that is slow may miss some.

## On the server

`internal/sync` reports what each push did after its transaction commits. Handing that over never waits and can't fail the push. A single worker in `internal/push` stores alerts in `push_events`, holds them and sends them.

- **Restarts.** Held alerts are in the database, so a restart picks up the ones still fresh. `push_sent` records each device that is done, so nobody is alerted twice.
- **Retries.** A failed send is tried up to 5 times, starting 30 seconds apart and doubling, or later if Google sends `Retry-After`. It stops once the alert is too old.
- **Dead tokens.** When Google says a token is unregistered, malformed or from another project, the server deletes it.
- **A crash** in the moment between a sync commit and storing the alert loses the alert, never the workout.

## What Google sees

One message per device, for example:

```json
{
  "token": "<the phone's push token>",
  "data": {
    "k": "friendFinished",
    "a": "0190a000-0000-7000-8000-00000000000a",
    "w": "0190a000-0000-7000-8000-0000000000b1",
    "d": "0190a000-0000-7000-8000-00000000000d",
    "pr": "1"
  },
  "android": { "priority": "HIGH", "ttl": "43200s" }
}
```

`k` is the category, `a` the user ID of whoever did it, `w` the workout's ID (left out for `joined`), `d` the receiving device's ID, and `pr` is there only when a finished workout had a PR. The IDs mean nothing outside your server, but they repeat, so Google could tell that the same unknown person trains on Mondays. Google also sees when each message is sent, your server's IP address, and what any app using Firebase tells it about the phone.

Names, usernames, workout titles, comments, exercises, weights and your server's address are never sent. A test in `internal/push` fails if a field is added.

## On the phone

- **One APK for every server.** The usual setup bakes a `google-services.json` into the app, which would tie the public APK to one person's Firebase project. lite asks its server for the project's client values (`GET /v1/push`) and starts Firebase with them. The server only hands out four values, each checked against its expected shape, and refuses a file with a private key in it.
- **No token without permission.** The app contacts Google only when notifications are allowed and the server has push on. It checks its token at launch and on return to the foreground, at most once an hour. If Google replaces a token while the app is closed, alerts stop until the app is next opened.
- **When the app is closed,** Android starts it for the message without running any JavaScript. `FirebaseStartProvider` starts Firebase from values saved on the phone, and `PushAlerts` writes the text from names saved on the phone: your friends, and others who commented where you can see it. A name it doesn't have becomes "A friend". It never shows an ID.
- **Signing out** deletes the token. If the phone is offline then, messages for the old session still arrive, and the phone drops them because `d` doesn't match. The same happens when the app opens and can't read its saved session. Signing in to another server, or a new Firebase project on the same one, replaces the token.
- **A tap** opens `lite://friend-workout/<id>`, `lite://history/<id>` for a reaction or comment, or `lite://friend/<id>` for an accepted invite. If the workout or the friend hasn't synced yet, the screen waits for it. If Android closed lite in the background, `plugins/withLatestIntent.js` makes it start on that page, not on the one it was first opened with.
- **The workout on screen** gets no alerts, and opening one clears its alerts. That includes the workout you're logging. Tapping a reaction to it or a comment on it goes to the workout screen.
- **The notification list on screen** keeps reactions, comments, answers and accepted invites quiet, since it shows them itself. While syncing fails it can't, and they come as usual. Once it has synced, it clears the ones from before.
- **Permission taken away.** The app deletes its token the next time it's opened. Until then messages still reach the phone through Google, and Android shows nothing.
- **Force stop.** Android delivers nothing to an app the user force-stopped until they open it again. Some phone makers do the same when they save battery.

## Adding an alert

A new one needs:

1. In `server/internal/sync/activity.go`, a new kind and a case in `add`. `joined` comes from an invite instead, so it has its own function.
2. In `server/internal/push/push.go`, an entry in `rules`, `Categories`, `stillTrue` and `audience`, which says who gets it. A private workout alerts nobody unless you allow it there. If one workout can cause several, give it its own `subject_id`, as `comment` does.
3. In the app's `modules/push-notifications`, an entry in `Kind` and its strings.
4. In the app, the category in `PUSH_CATEGORIES`, its group in `push/levels.ts` and its labels in `notifications-section.tsx`. The app sends that list with its token.

Never add to `firstKinds`: those are for apps from before the list. A rule about who may see a workout belongs in `audience`, which every alert goes through.

## Testing

`go test ./internal/push` runs the rules against a real database and the sender against a fake FCM server. Delivery itself needs a Firebase project and a phone with Google Play services.

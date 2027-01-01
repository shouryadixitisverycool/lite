# Architecture draft

lite. Status: draft, 2026-12-13.

## Goal for the break

By the first day back at college, all four of us log every workout in this app instead of Hevy, see each other train, and have no reason to switch back.

## Stack

| Part | Choice |
|---|---|
| Phone app (iOS + Android) | Expo + React Native, TypeScript, one codebase |
| iOS native look | `expo-glass-effect` (Liquid Glass), native stack navigation |
| Android native look | `@expo/ui/jetpack-compose` (real Material 3 widgets), Material You colors |
| Local storage | SQLite via `expo-sqlite` |
| Watch | Kotlin + Compose for Wear OS, separate Gradle project |
| Phone to watch bridge | Small local Expo module (Kotlin) wrapping the Wearable Data Layer API |
| Server | Go, PostgreSQL, Docker Compose |

This copies the approach T3 Code uses in `pingdotgg/t3code/apps/mobile` (Expo 58, `expo-glass-effect`, `@expo/ui`). We copy the layering and skip their forks and custom C++.

## Repo layout

```
apps/
  mobile/          Expo app. Screens, navigation, UI kit.
  wear/            Kotlin Wear OS app.
server/            Go module. API, sync, Postgres migrations.
packages/
  core/            Plain TypeScript. No React, no Expo imports.
                   Domain types, PR detection, streaks, achievements,
                   volume/1RM math, SQLite store, sync client.
  protocol/        The wire format. Source of truth for TS and Go types.
docs/
```

## Rule 1: screens never check the platform

No `Platform.OS` in feature code. Screens only use the UI kit in `apps/mobile/src/ui/`. Each kit component has a `.ios.tsx` and `.android.tsx` file, and Metro picks the right one at build time.

The kit stays small:

- `Button`, `IconButton`
- `AppBar`, `TabBar`
- `Sheet`
- `Switch`
- `Surface` (glass on iOS, tonal surface on Android)
- `Icon` (Material Symbols from a small bundled font, the same on every platform)
- `NumberStepper` (weight and reps input, the most-used control in the app)
- `Haptic`

If a screen needs something the kit lacks, add it to the kit. Don't branch in the screen.

## Rule 2: one set of color tokens

Define semantic tokens once (`screen`, `card`, `primary`, `onPrimary`, `pr`, `muted`). iOS gets fixed values. Android fills them from the system Material You palette. React Native views and Compose widgets read the same tokens.

## Rule 3: logic lives in `packages/core`

Anything that isn't drawing pixels goes in `core`: PR detection, streaks, achievements, the SQLite store, the sync client. It must run in plain Node so we can unit test it and benchmark it without a phone.

## Local-first logging

The network is never on the path of logging a set.

1. Tap "set done". The UI updates in the same frame.
2. One SQLite transaction writes the set and appends a row to the `outbox` table.
3. The rest timer starts locally. On Android its notification appears, and an exact alarm vibrates when the rest ends, even if the app is closed.
4. `core` checks for a PR against local history.
5. The sync client sends outbox rows in the background.

Every workout, exercise entry, set and outbox operation gets an ID generated on the device (UUIDv7, so IDs sort by time). The server applies each operation at most once, keyed by its ID, so retries can't duplicate a set.

Sync is push then pull:

- **Push:** `POST /sync/push` with a batch of operations. The server returns which IDs it applied.
- **Pull:** `GET /sync/pull?since=<cursor>` returns everything visible to you that changed since the cursor: your own data from other devices, and your friends' finished workouts.
- **Live:** one WebSocket per open app, used only for "friend is training now" and live set updates. If it drops, nothing breaks. The next pull catches up.
- **Push notifications:** alerts for friends whose app is closed, on Android, through Firebase. Optional per server. See [push-notifications.md](push-notifications.md).

Conflict rule for month one: last write wins per field, using the server's receive order. Sets are almost never edited from two devices at once, so this holds until the watch can run a workout on its own.

## Watch (month one scope)

A companion app, not a standalone one.

- Mirrors the workout running on the phone: current exercise, next set, weight and reps.
- "Set done" button on the wrist.
- Rest timer with a vibration when it ends.
- PR buzz.

The phone owns the workout. The watch sends "set done" messages through the Data Layer, the phone applies them through the same `core` code path, and sends back the new state. The watch keeps a small local queue so a tap still lands if Bluetooth drops for a moment.

Wear OS only pairs with Android phones. The one watch in the group belongs to an Android user, so that fits.

## Friends screen (instead of a feed)

One screen with what friends did lately:

- **Training now.** Live dot while connected ([UI.md](UI.md)), current exercise, set count. Tap to follow along.
- **Workouts of the last two weeks.** One poster each, at most 20, with the best set. Tap to react, or tap the name for the full sets.
- **Reactions and comments.** One tap to react to a workout or a completed set, plus short plain-text comments. Everyone who can see the workout sees them. No replies or threads. [sync/social.md](sync/social.md) has the rules.
- **Private workouts.** The server never sends one to anyone but its owner.
- **Week strip.** Who trained on which day this week.

No infinite scroll, no strangers, no public profiles. Friendships are mutual and start from an invite link, or from signing up with a server invite code a friend made with "Add as friend" on.

## Speed targets

Measured on release builds, on the slowest Android phone in the group and on the one iPhone.

| Action | Target |
|---|---|
| Tap "set done" to visible change | < 50 ms |
| Set saved to SQLite | < 20 ms |
| Cold start to usable workout screen | < 1 s |
| Open friends screen from cache | < 100 ms |
| Server p95 for sync push/pull | < 50 ms |

## Who owns what

| Person | Devices | Owns |
|---|---|---|
| You | Android, Linux | Go server, `protocol`, sync client in `core`, performance tooling |
| Watch friend | Android + Wear OS watch, Linux | Wear OS app, Data Layer Expo module, UI kit `.android.tsx` |
| Mac friend | iPhone + Mac | UI kit `.ios.tsx`, glass, design tokens for both platforms (including the Material You mapping), iOS builds, overall look |
| Friend C | Android, Linux | `core` domain logic: logging flow, exercise library, PRs, streaks, achievements; workout screens |

Each person reviews the PRs that touch their area. You have final say on `protocol` and sync. The Mac friend has final say on how things look.

### What the devices mean

- **Android is the main dev platform.** Three of us build and test on Android every day, so Android bugs get caught fast. iOS only gets tested when the Mac friend runs it.
- **The Mac friend is the only path to iOS.** They build iOS on their Mac and check every merged UI change on their iPhone at least every couple of days, so iOS bugs don't pile up until week 4. Everyone else writes only shared code or `.android.tsx` files, which a Linux machine can test.
- **No $99 Apple account needed for now.** With one iPhone user, the Mac friend can install from Xcode with a free Apple ID. The catch is that the app has to be reinstalled every 7 days. Pay for TestFlight only when a second iPhone user joins.
- **The watch friend is the only one with real Wear OS hardware.** Others can run the Wear OS emulator on Linux. Pairing, Bluetooth drops and battery behavior need the real watch.
- **Android builds go out as APKs.** Sideload them, or set up a free Google Play internal test track later. No Play Store review needed.

## Exercise library

Checked 2026-12-13.

| Source | Data | Images | Verdict |
|---|---|---|---|
| [free-exercise-db](https://github.com/yuhonas/free-exercise-db) | 887 exercises: primary and secondary muscles, equipment, level, force, mechanic, step-by-step instructions. Public domain (Unlicense). | 2 photos per exercise, but the README says they were "sourced from the web without confirmed copyright clearance" and are not covered by the license. | **Use the data.** Don't ship the photos in our repo. |
| [wger](https://wger.de/api/v2/) | 986 exercises (English), CC-BY-SA 4.0. Muscles, equipment, translations. | 402 images total, licensed per image. | **Use its images where licensed,** with attribution. |
| [ExerciseDB](https://github.com/ExerciseDB/exercisedb-api) | 11,000+ exercises, GIFs and videos. | Hosted by them. Commercial plans; the free endpoints are marked "not recommended for production". Terms page didn't load for me. | **Skip.** Hard dependency on a company's API is the opposite of self-hosted. |

Plan:

- Seed the library from free-exercise-db JSON, without its step-by-step instructions, which no screen shows. Map its muscle names to one fixed muscle list in `core`.
- For visuals, draw a body diagram with the exercise's primary and secondary muscles highlighted, from an openly licensed body SVG. Every exercise gets a visual this way, and it works offline at a few KB.
- Add wger photos where one exists and its license allows it.
- Anyone can attach their own photo or video to an exercise on their server.
- A self-hoster who wants the free-exercise-db photos can download them on their own server with a script. We don't commit them.

There is no free, openly licensed set of Hevy-style form animations. That gap stays.

## Hevy import

Hevy's settings have a CSV export of all workouts. Expected columns (check against a real export first): workout title, start and end time, description, `exercise_title`, `superset_id`, `exercise_notes`, `set_index`, `set_type`, `weight_kg`, `reps`, `distance_km`, `duration_seconds`, `rpe`.

- Parsing is the easy part. Matching names is the real work. Hevy names exercises like `Bench Press (Barbell)`, and those have to map to our IDs.
- Keep a checked-in mapping table from Hevy names to our exercise IDs. An agent can draft it from Hevy's library and our seed data. A human reviews it.
- Unmatched names become custom exercises under the same name, so no history is lost. The user can merge them later.
- Imported workouts go through the same `core` code as live logging, so PRs and streaks recompute from history.
- Week 3. All four of us export from Hevy in week 1 so we have real test files.

## Open questions

- [x] Devices: three Android phones on Linux, one iPhone + Mac, one Wear OS watch. See "What the devices mean".
- [ ] Protocol format: JSON with types generated from one schema, or Protobuf. Start with JSON, measure later.
- [x] Exercise library: see "Exercise library" below.
- [x] Hevy import: yes, in scope. See "Hevy import" below.
- [x] Distribution: sideloaded APKs on Android, Xcode install with a free Apple ID on the one iPhone.

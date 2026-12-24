<p align="center"><img src="assets/icon.png" width="128" alt="lite icon"></p>

# lite

A gym tracker for you and your friends. You log workouts, see when your friends are training, and get a nudge when someone hits a PR. There's no public feed, no subscription and no paywall. You run the server yourself.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/workout-dark.webp">
    <img src="docs/images/workout-light.webp" width="24%" alt="A workout with a loaded barbell, the plates to pick from, and 70 kg for 8 reps">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/friends-dark.webp">
    <img src="docs/images/friends-light.webp" width="24%" alt="Friends as 3D figures, two of them in the middle of a lift, with comments and reactions below">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/friend-dark.webp">
    <img src="docs/images/friend-light.webp" width="24%" alt="A friend's page with their streak, the muscles they trained lately and their last 90 days">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/achievements-dark.webp">
    <img src="docs/images/achievements-light.webp" width="24%" alt="Achievements for streaks, workouts, total weight and lifts">
  </picture>
</p>

## What it does

**Logging**

- Load a 3D bar by tapping plates, or pick up a dumbbell or kettlebell from the rack. You can tell the app which bars and plates your gym has.
- Mark warm-up and failure sets, and log drop sets as part of the set they follow.
- Each exercise shows what you did last time and keeps your note for the next workout.
- The rest timer runs in a notification and vibrates when it ends, also with the app closed.
- Every set is saved on your phone first, so logging works without a connection. The app syncs when it has one.
- Pick from about 900 exercises or add your own, and plan routines in folders and by weekday.
- Import your history from a Hevy CSV export.

**Friends**

- See who's training now and what they're lifting.
- React to a set or a workout, and leave comments.
- Compare lifts, and check the leaderboards and your group's month.
- Keep one workout private, or all of them. Your friends' phones never receive a private one.
- Join with one invite link that has the server and the code in it.

**Progress**

- Records, streaks, achievements, and a recap of each month and year.

## Get the app

lite runs on Android phones with a 64-bit ARM chip, which is nearly all recent ones. Download `lite-<version>-arm64.apk` from the newest `app-v…` [release](https://github.com/shouryadixitisverycool/lite/releases) and open it on your phone. To update, install the new one over it. Your workouts stay.

You need an account on a lite server. Ask the friend who runs yours for an invite link, or run one yourself.

The app is in active development, and a small group of friends uses it. There's no iPhone release yet. There's no watch app either, but the phone's side of one is in the code.

## Run a server

Follow [deploy/README.md](deploy/README.md). You download a compose file and run a released image, so you don't need this repo. A cheap VPS with 1 GB of RAM or a Raspberry Pi 4 is enough. The guide also covers updates, backups and phone notifications, which need a free Firebase project.

Update the server before the app. A newer app still syncs with a slightly older server, and holds back what that server doesn't know until you update it.

## Work on lite

| Folder | What's in it |
|---|---|
| [`apps/mobile`](apps/mobile) | The phone app, in Expo and React Native |
| [`packages/core`](packages/core) | The rules for sets, records and sync, in plain TypeScript |
| [`server`](server) | The server, in Go with PostgreSQL |
| [`tests/e2e`](tests/e2e) | Tests that run several phones against a real server |

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the design, [docs/sync-protocol.md](docs/sync-protocol.md) how phones and the server talk, and [docs/UI.md](docs/UI.md) how the app should look and behave.

### Server

```sh
cp .env.example .env   # set POSTGRES_PASSWORD
docker compose up -d --build
curl localhost:8080/v1/meta
```

Details in [server/README.md](server/README.md).

### App and shared code

The TypeScript code is a pnpm workspace (`apps/*`, `packages/*`). Shared logic lives in `packages/core` (`@lite/core`). It runs in plain Node, and the app bundles the same source, so core can't use React, Expo or Node built-ins. You need Node 24 or later.

```sh
corepack enable   # pnpm then runs the version pinned in package.json
pnpm i
pnpm --filter @lite/core test
pnpm --filter @lite/mobile web   # then open http://localhost:8081/?preview=1
```

The last command runs the app in your browser with sample data, without a server or an emulator. The screenshots above come from it. For an Android build, see [apps/mobile/README.md](apps/mobile/README.md).

Node 25 and later don't ship corepack. On those, run `npm i -g corepack` first.

`pnpm typecheck`, `pnpm lint` and `pnpm test` run across the whole workspace. `pnpm format` fixes formatting.

`@lite/core` has no build step. Its `exports` point at `src/index.ts`, and its relative imports end in `.ts`. A package that imports it must extend `tsconfig.base.json`, which sets `allowImportingTsExtensions` and the strict flags (including `erasableSyntaxOnly`, so no enums). An Expo app can extend both: `"extends": ["expo/tsconfig.base", "../../tsconfig.base.json"]`.

## License

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

MIT + NO CLAUDE License (`MITNC-1.0` / `LicenseRef-MITNC-1.0`). See [LICENSE](LICENSE).

## Credits

The Grove, Ocean, Ember and Iris themes start from the palettes of the same names in [T3 Code](https://github.com/pingdotgg/t3code), and the Appearance screen follows its layout. T3 Code is MIT licensed, Copyright (c) 2026 T3 Tools Inc. The full notice is in [palettes.ts](apps/mobile/src/ui/palettes.ts).

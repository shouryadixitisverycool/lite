<p align="center"><img src="assets/icon.png" width="128" alt="lite app icon"></p>

# lite

lite is a self-hosted gym tracker for small groups of friends. Log workouts offline on your phone, see who is training right now, and cheer each other on when someone hits a PR. There is no subscription and no public feed. Your group runs its own server and controls who joins.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/workout-dark.webp">
    <img src="docs/images/workout-light.webp" width="24%" alt="Workout screen showing Barbell Bench Press with a 3D barbell loaded to 70 kg, selectable plates, a rep picker, and rest presets">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/friends-dark.webp">
    <img src="docs/images/friends-light.webp" width="24%" alt="Friends screen showing 3D figures for four friends, two mid-lift with worked muscles highlighted, plus recent comments and reactions">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/friend-dark.webp">
    <img src="docs/images/friend-light.webp" width="24%" alt="Friend profile showing recently worked muscles, a 16-week streak, a 90-day activity grid, and all-time lift totals">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/achievements-dark.webp">
    <img src="docs/images/achievements-light.webp" width="24%" alt="Achievements screen showing the next milestone at 100 kg Squat and earned badges for streaks, workouts, total weight lifted, and lifts">
  </picture>
</p>

## Features

### Logging workouts

- **3D weight loading.** Load plates onto a barbell or EZ bar, grab a dumbbell or kettlebell off the rack, or move the pin on a cable or machine stack. You can set the exact bars and plates your gym carries in Settings.
- **Set types and timed holds.** Mark warm-up and failure sets, attach drop sets under the set they follow, and time holds like planks with the built-in stopwatch.
- **Last session and exercise notes.** Each exercise displays what you did last time and carries your personal note forward to the next workout.
- **Background rest timer.** The countdown runs in an Android notification and vibrates when time runs out, even after you close the app.
- **Offline first.** Every set saves to SQLite on your phone first, so dead gym Wi-Fi never gets in the way. The app syncs pending changes once your connection returns.
- **Exercises, routines, and Hevy import.** Pick from 897 built-in exercises or add custom ones. Organize routines in folders, schedule them by weekday, and import past training history from a Hevy CSV export.

### Training with friends

- **Live gym floor.** See which friends are lifting right now and follow their current workout as they log sets.
- **Reactions and comments.** React to a whole workout or a single set, and leave short comments.
- **Comparisons and group recaps.** Compare lifts against a friend, browse group leaderboards, and look back at your group's month together.
- **Privacy controls.** Keep a single workout private, or make workouts private by default in Settings. The server never sends private workouts to friends' phones.
- **One-link invites.** Join a server through one invite link that fills in both the server address and the single-use invite code.
- **Optional Android push alerts.** When your server has Firebase configured, friends can receive alerts for started workouts, finished workouts, PRs, reactions, comments, answers, and accepted invites. A list in the app has them too, on any phone.

### Progress

Track personal records, weekly streaks, and milestone achievements, and read monthly and yearly recaps of your training.

## Installing the app

lite runs on Android phones with a 64-bit ARM processor, which covers almost every modern Android device. Download `lite-<version>-arm64.apk` from the newest `app-v*` release on the [Releases](https://github.com/shouryadixitisverycool/lite/releases) page and open it on your phone. Android asks you to allow installs from your browser or file manager the first time. To update later, install the newer APK over the existing one. Your local workout history stays intact.

You need an account on a lite server to sign in. Ask whoever hosts your group's server for an invite link, or set up your own server using the guide below.

A small group of friends uses lite every day, and development is still active. There is no iPhone release yet. There is no Wear OS watch app either, though the shared relay logic for one lives in `packages/core/src/watch`.

## Running your own server

Follow [deploy/README.md](deploy/README.md) to host a server for your group. You download a Docker Compose file and pull a prebuilt image, so you do not need to clone this repository or install build tools. Once the server is running, generate the first sign-up invite code with `docker compose exec server /lite-server admin invite` as shown in [server/README.md](server/README.md#first-account).

A VPS with 1 GB of RAM or a Raspberry Pi 4 or 5 running a 64-bit OS is enough for the server and PostgreSQL. The deployment guide also covers HTTPS with Caddy, reverse proxies, updates, automated daily backups, restores, and optional Android push notifications through a free Firebase project.

Update the server before updating the app. A newer app still syncs with an older server down to its minimum supported protocol version and queues unsupported changes on the phone until the server catches up. Below that floor, the app stops syncing until you update the server.

## Working on the code

Run `./scripts/dev.sh` to install everything, start a local server and serve the web preview. [CONTRIBUTING.md](CONTRIBUTING.md) covers the setup, the checks to run and pull requests.

| Folder | What lives here |
|---|---|
| [`apps/mobile`](apps/mobile) | Expo and React Native phone app |
| [`packages/core`](packages/core) | Plain TypeScript domain logic for sets, records, SQLite storage, and sync |
| [`server`](server) | Go API server and PostgreSQL migrations |
| [`tests/e2e`](tests/e2e) | Cross-stack sync and chaos tests running simulated devices against a real server |

Start with [docs/sync-protocol.md](docs/sync-protocol.md) for the wire contract and [docs/UI.md](docs/UI.md) for how screens behave. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) keeps the early architecture draft from the start of the project, and [docs/push-notifications.md](docs/push-notifications.md) explains how Firebase alerts work.

### Server

Skip this if you ran `./scripts/dev.sh`. It already made your `.env` and started the server.

```sh
cp .env.example .env   # set POSTGRES_PASSWORD
docker compose up -d --build
curl localhost:8080/v1/meta
```

Read [server/README.md](server/README.md) to run the Go binary locally without Docker, generate the first admin invite code, configure environment variables, or run the Go test suite.

### App and shared code

The TypeScript workspace uses pnpm across `apps/*` and `packages/*` and requires Node 24 or later. Shared logic lives in `packages/core`, imported as `@lite/core`. Plain Node runs it directly for tests, and the mobile app bundles the same source, so non-test code in `packages/core` cannot import React, Expo, or Node built-ins.

```sh
corepack enable   # uses the pnpm version pinned in package.json
pnpm i
pnpm --filter @lite/core test
pnpm --filter @lite/mobile web   # then open http://localhost:8081/?preview=1
```

Node 25 and later do not ship corepack, so run `npm i -g corepack` first on those versions.

Opening `http://localhost:8081/?preview=1` runs the app in your browser with seeded sample data and an in-memory database, without a server or an emulator. The screenshots at the top come from web preview. Web preview is for UI inspection only and cannot run live server sync, so testing against a local server requires an Android emulator or device. See [apps/mobile/README.md](apps/mobile/README.md) for Android builds.

Root workspace scripts:

- `pnpm typecheck`, `pnpm lint`, and `pnpm test` check types, lint, and run Vitest tests across the workspace.
- `NODE_OPTIONS=--max-old-space-size=8192 pnpm test:render` runs the Jest render tests in `apps/mobile`, which need more than Node's default 4 GB heap.
- `pnpm format` runs `biome check --write` to fix formatting, import order, and safe lint issues.

`tests/e2e` sits outside the pnpm workspace with its own lockfile. See [tests/e2e/README.md](tests/e2e/README.md) to run it against PostgreSQL.

`@lite/core` has no build step. Its `exports` point to `src/index.ts`, and relative imports inside it keep their `.ts` extensions. Any package that imports `@lite/core` must extend `tsconfig.base.json`, which turns on `allowImportingTsExtensions` and strict checks including `erasableSyntaxOnly`, so TypeScript enums are not allowed. An Expo package can extend both configs with `"extends": ["expo/tsconfig.base", "../../tsconfig.base.json"]`.

## License

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

MIT License. See [LICENSE](LICENSE).

## Credits

The Grove, Ocean, Ember and Iris themes start from the palettes of the same names in [T3 Code](https://github.com/pingdotgg/t3code), and the Appearance screen follows its layout. The segmented controls follow the one on its usage tab. T3 Code is MIT licensed, Copyright (c) 2026 T3 Tools Inc. The full notice is in [palettes.ts](apps/mobile/src/ui/palettes.ts).

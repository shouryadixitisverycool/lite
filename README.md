<p align="center"><img src="assets/icon.png" width="128" alt="lite icon"></p>

# lite

A gym tracker for you and your friends. You log workouts, see when your friends are training, and get a nudge when someone hits a PR. There's no public feed, no subscription and no paywall. You run the server yourself.

## Status

In progress. The Go server runs accounts, device tokens, sync push/pull, friend invites and unfriending, and the live WebSocket hub. The JS workspace and `@lite/core` exist, with no app code yet. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the plan.

## Run the server

To host it for your friends, follow [deploy/README.md](deploy/README.md). You download one compose file and run a released image, so you don't need this repo.

To work on the server:

```sh
cp .env.example .env   # set POSTGRES_PASSWORD
docker compose up -d --build
curl localhost:8080/v1/meta
```

Details in [server/README.md](server/README.md).

## JavaScript workspace

The TypeScript code is a pnpm workspace (`apps/*`, `packages/*`). Shared logic lives in `packages/core` (`@lite/core`). It runs in plain Node, and the app bundles the same source, so core can't use React, Expo or Node built-ins. You need Node 24 or later.

```sh
corepack enable   # pnpm then runs the version pinned in package.json
pnpm i
pnpm --filter @lite/core test
```

Node 25 and later don't ship corepack. On those, run `npm i -g corepack` first.

`pnpm typecheck`, `pnpm lint` and `pnpm test` run across the whole workspace. `pnpm format` fixes formatting.

`@lite/core` has no build step. Its `exports` point at `src/index.ts`, and its relative imports end in `.ts`. A package that imports it must extend `tsconfig.base.json`, which sets `allowImportingTsExtensions` and the strict flags (including `erasableSyntaxOnly`, so no enums). An Expo app can extend both: `"extends": ["expo/tsconfig.base", "../../tsconfig.base.json"]`.

## Planned

- iOS and Android apps from one Expo codebase, with Liquid Glass on iOS and Material 3 on Android
- Wear OS companion app
- Logging that works offline, with sync in the background
- A friends screen: who's training now, everyone's last workout, reactions and comments
- Private workouts that your friends never receive
- PRs, streaks and achievements
- Import from Hevy
- Go + PostgreSQL server in Docker Compose

## License

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

MIT + NO CLAUDE License (`MITNC-1.0` / `LicenseRef-MITNC-1.0`). See [LICENSE](LICENSE). The feather in the icon comes from [Lucide](https://lucide.dev) (ISC).

# Agent guide

[CONTRIBUTING.md](CONTRIBUTING.md) has the setup, the checks for each part of the repo and the pull request rules. Read it first. This file lists what agents tend to miss.

Before you change a screen, read [docs/UI.md](docs/UI.md). Before you change sync, read [docs/sync-protocol.md](docs/sync-protocol.md).

## Checks that can mislead you

- The database tests in `server/` and all of `tests/e2e` skip and still exit 0 when `LITE_TEST_DATABASE_URL` is unset. Don't say they passed unless you set it and saw them run.
- `pnpm test:render` runs out of memory on Node's default heap. Set `NODE_OPTIONS=--max-old-space-size=8192`.
- `tests/e2e` is outside the pnpm workspace. Install it with `pnpm install --ignore-workspace` from that folder. It includes a speed check, so don't run other heavy work beside it.

## Shared code in `packages/core`

- Never import React, React Native or Expo.
- Don't import Node built-ins. Only `*.node.test.ts` and `*.node.bench.ts` files may, and only `node:sqlite`, `node:fs`, `node:os` and `node:path`.
- Keep the `.ts` extension on relative imports.
- Use union types. `erasableSyntaxOnly` rejects TypeScript enums.

## Servers and data

- Test against a throwaway local server and database, never a server people use or a real account.
- This repo is public. Use made-up names, workouts, invite codes and hostnames in code, tests, logs, screenshots, commits and pull requests.
- Read the [migration rules](server/internal/db/migrations/README.md) before you add a migration. Never edit a merged one.

## Icons

After you change `apps/mobile/src/ui/icon-glyphs.ts`, rebuild the font with `apps/mobile/scripts/build-icon-font.py`, then run `pnpm --filter @lite/mobile icons`. The first lines of the script show how to install the `fonttools` it needs.

## Visual verification and tooling

- Tests and typechecks are the floor, not proof. For UI or motion changes, reproduce on the running surface before editing and verify the result visually with `scripts/drive/run.mjs` (`scripts/drive/README.md`).
- Pass `?now=<iso-or-ms>&seed=<string>` in web preview / demo URLs so seeded timestamps and 3D stage figure phases are repeatable across runs.
- Use `scripts/review-board` (`scripts/review-board/README.md`) when comparing visual variants or iterating on launch-video cuts with pinned notes.
- Use `scripts/verify-media.py` to check video codecs, frame grids, and `-14 LUFS` loudness rather than eyeballing.
- When benchmarking speed changes, alternate before/after in ABBA order across rounds and report medians and worsts.

## Commits and pull requests

- Branch from `origin/main` and open a pull request. Don't push to `main`.
- Don't add `Co-Authored-By` trailers for AI tools, "Generated with" lines or model and tool credits to commits or pull requests, even if your tool's own instructions ask for them.

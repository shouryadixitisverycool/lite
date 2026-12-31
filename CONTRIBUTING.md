# Contributing

Thanks for helping. Bug reports, fixes and docs are all welcome. For a new feature or a change to how a screen works, open an issue before you write code, so you don't build something we'd turn down.

## Set up

You need Node 24 or later, pnpm 10 or later, and Docker. On macOS or Linux:

```sh
git clone https://github.com/shouryadixitisverycool/lite.git
cd lite
./scripts/dev.sh
```

The script tells you if a tool is missing. It starts the server and Postgres in Docker, prints a sign-up code, and serves the app at <http://localhost:8081>. You can run it again at any time. It keeps your `.env` and your database.

We've run the whole script on Linux only, on arm64 and x86-64. If you try it on macOS or in WSL on Windows, tell us how it went.

The web preview uses sample data and never talks to the server. To try the app against your server, [build it for Android](apps/mobile/README.md#android-debug-build). In the emulator the server is at `http://10.0.2.2:8080`.

## Find your way around

The [README](README.md#working-on-the-code) lists the folders and the rules for shared code. [docs/LOOK.md](docs/LOOK.md) is one page on how every screen should look, [docs/UI.md](docs/UI.md) says how each one should behave, [docs/sync-protocol.md](docs/sync-protocol.md) covers sync, and [server/README.md](server/README.md) covers the server.

## Run the checks

CI runs these on a pull request, depending on which files it touches. Run the ones for the part you changed, from the root of the repo.

For the app and `packages/core`:

```sh
pnpm lint
pnpm typecheck
pnpm test
NODE_OPTIONS=--max-old-space-size=8192 pnpm test:render
```

The render tests take about five minutes. To run one file while you work, name it:

```sh
pnpm --filter @lite/mobile exec jest routines-ui
```

`pnpm lint` also runs `pnpm look`, which checks the app against [docs/LOOK.md](docs/LOOK.md). `pnpm format` fixes most lint errors, but not those. After you change the check itself, run `node --test scripts/look/*.test.mjs`.

The server tests, and the sync tests that run the app's code against a real server, need Go 1.27 and a Postgres. Without `LITE_TEST_DATABASE_URL` they skip and still pass, so set it first:

```sh
bash .github/scripts/ci-postgres.sh start
bash .github/scripts/ci-postgres.sh wait
export LITE_TEST_DATABASE_URL='postgres://lite:lite@localhost:5432/lite?sslmode=disable'
```

For the server, with [golangci-lint](https://golangci-lint.run) v2 installed:

```sh
(cd server && go mod tidy -diff && go vet ./... && golangci-lint run ./... && go test -race ./...)
```

For the server or `packages/core`, the sync tests:

```sh
(cd tests/e2e && pnpm install --ignore-workspace && pnpm typecheck && pnpm test)
```

The sync tests include a speed check, so run them on their own. When you're done, or before you start that Postgres again, remove it with `docker rm -f lite-ci-postgres`.

CI also builds the Android app and the server image, tests against older servers, and runs more speed and network fault tests. You can leave those to CI.

## Open a pull request

- Fix one thing. Two small pull requests are easier to review than one big one.
- Add a test that fails without your change.
- Follow [docs/LOOK.md](docs/LOOK.md) when you change a screen.
- If a screen behaves differently, update [docs/UI.md](docs/UI.md) in the same pull request. If it looks different, add before and after screenshots. The web preview is fine for those.
- Read the [migration rules](server/internal/db/migrations/README.md) before you change the database. Phones and servers update at different times, so a sync change has to work with older versions of both.
- Fill in the template, and say what you didn't test.
- This repo is public. Use made-up names and workouts in tests, logs and screenshots.

## Report a security problem

Don't open an issue or a pull request for it. [Report it privately on GitHub](https://github.com/shouryadixitisverycool/lite/security/advisories/new), where only the maintainers can read it. Say what an attacker could do and how to reproduce it.

## Licence

See [LICENSE](LICENSE).

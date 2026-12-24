# Cross-stack sync tests

These tests run the real `@lite/core` sync client (`SyncEngine`, the fetch transport, `LiveClient`, the local writer) against a real `lite-server` binary and Postgres 18. Each `Device` is one app install with its own in-memory store, so one test can play Alice's phone and tablet against Bob's phone.

The package sits outside the pnpm workspace on purpose. It has its own lockfile and imports core straight from `packages/core/src`, which Node 24 runs without a build step.

## Running

You need Go, Node 24 and a Postgres role that can create databases.

```sh
cd tests/e2e
pnpm install --ignore-workspace
LITE_TEST_DATABASE_URL='postgres://lite:lite@localhost:5432/lite?sslmode=disable' pnpm test
```

Without `LITE_TEST_DATABASE_URL` the suite is skipped.

The harness builds `server/cmd/lite-server` into a temp directory, creates a database named `lite_e2e_<random>`, starts the server on a free loopback port and waits for `/readyz`. Teardown stops the server and drops the database with `FORCE`.

| Variable | Effect |
|---|---|
| `LITE_TEST_DATABASE_URL` | Admin connection used to create and drop the test database. Same variable as the Go integration tests. |
| `LITE_E2E_SERVER_BIN` | Use this binary instead of running `go build`. |
| `LITE_E2E_OLD_SERVER_BIN` | A `lite-server` built from the last commit at protocol 3, for the part of `version-skew.e2e.test.ts` that needs one. Without it that part is skipped. `e2e.yml` has the commit and the build command. |
| `LITE_E2E_V5_SERVER_BIN` | The same for protocol 5, built from `server-v0.4.0`. |
| `LITE_E2E_SERVER_LOG` | Append the server's log here. Each test file starts its own server, and they all append to this file. Defaults to the temp directory, which teardown deletes. |

The suite prints push, pull and live round-trip latencies at the end.

`live-latency.e2e.test.ts` runs on its own server and accounts. One of Eli's four friends completes a set and pushes, 40 times, and it times push start to the set landing in Eli's store. It prints p50/p95 for that, for the `changed` frame, for the pull and for applying the page, then fails if p50 is over 50 ms or p95 is over 120 ms, or if any sample cost Eli more than one pull. Each sample waits out the server's 1 s throttle for its owner so it measures the first `changed`, which is what a set every few minutes gets. The friends take turns, so a round of four samples waits out one window and the 40 samples take about 10 s. `LITE_E2E_LIVE_ITERATIONS`, `LITE_E2E_LIVE_P50_BUDGET_MS` and `LITE_E2E_LIVE_P95_BUDGET_MS` override the count and the budgets.

`pnpm test:chaos` runs the chaos suite (below). It needs the same variables.

## Layout

- `harness.ts` starts and stops the server and database.
- `client.ts` has `Device`, the wire recorder and small REST helpers for the account and friend routes that core doesn't wrap.
- `live-latency.e2e.test.ts` is the live latency gate described above.
- `chaos-proxy.ts` is the fault-injecting proxy for the chaos suite.
- `chaos-model.ts` records what the user did and builds comparable views of a store or of Postgres.
- `chaos.e2e.test.ts` is the chaos suite.
- `sync.e2e.test.ts` is the scenarios. They run in order on one server, and later steps use the accounts and workouts that earlier steps made.
- `social.e2e.test.ts` checks who sees reactions, comments, private workouts and exercise notes, with an owner, two friends who don't know each other, and a stranger. It searches every byte each phone received, not only its store.
- `version-skew.e2e.test.ts` runs the app and the server at different versions, for routine days, the default for who can see new workouts, exercise notes and split sets. Older apps edit a routine and a split set on this server. This app also syncs with two real older servers, at protocol 3 and 5, which are then updated on the same database.
- `import.e2e.test.ts` pushes a Hevy import through the real server and checks that re-importing sends nothing.

## Chaos suite

`chaos.e2e.test.ts` puts each device behind its own `ChaosProxy`, a small TCP proxy that carries both the HTTP sync traffic and the `/v1/live` WebSocket. It adds latency and jitter, caps bandwidth, stalls like a lost packet, resets random connections, refuses or blackholes everything for an offline period, and freezes sockets without closing them (half-open). It also knows where HTTP requests start and end, so a test can reset a push half-way through the upload, or after the server committed it but before the client reads the answer. Toxiproxy works on byte streams and timers only, so those faults would race; an in-process proxy also needs nothing extra in CI.

Devices use production backoff and timeouts. Two things are shortened so the suite runs in about two minutes: the server pings every second (`LITE_LIVE_PING_INTERVAL=1s`) and the client's silence timeout is 3 s instead of 50 s. Devices are wired like the app: live traffic tells the engine the server can be reached (`onAlive` to `noteServerReachable()`), and a successful sync tells a reconnecting live socket.

Scenarios:

- A whole workout logged on a flapping gym link, with a push cut mid-upload, a push whose response is lost after the server committed it (while another device edits the same field), a pull cut mid-response, an offline gap, and a half-open socket that only the client's 8 s idle timer clears.
- A week offline, then a 296-op outbox with long notes that has to split by the 256 KiB batch cap.
- Wi-Fi with no route: everything blackholed for 4 s, no OS "online" event. The push stuck on the dead link must give up at the 6 s response-start timer.
- A live socket that dies with no close frame, and one that's reset.
- The server restarting gracefully and crashing while a push is in flight, then a 15 s outage after which the sync loop and the live socket must come back together: whichever gets through first pulls the other along.
- First sync of three years of history (about 10,000 rows) on new devices over a 256 KiB/s link with resets mid-page, while the user logs a set.

Each scenario ends by checking that the model of what the user did, Postgres, the logging device, the friend's device and freshly synced oracle devices on a clean link agree exactly; that outboxes are empty; that every opId was applied exactly once (a `duplicate` only where an earlier attempt was lost); and that every cursor is at its owner's tip.

The suite prints how long each fault took to recover (time from network back, or fault fired, until the friend's store is right) and writes the table to the GitHub job summary.

The scenarios wait on production timers, so the whole suite takes about two minutes. CI splits it across four parallel jobs (`chaos.yml`), each running one shard from `SHARD_OF` in `chaos.e2e.test.ts`. A new scenario needs an entry there; the suite fails if one is missing or stale. `chaos.yml` runs on pull requests that touch the sync client, the protocol, core's entry point, server runtime code, or this directory, and on every push to `main`, every night, and by hand.

| Variable | Effect |
|---|---|
| `LITE_CHAOS_SEED` | Seed for link jitter, which connections reset, and backoff jitter. Default `20261215`. The seed fixes the fault plan; timing still varies by machine. |
| `LITE_CHAOS_SHARD` | Run only shard `1` to `4` of the scenarios. Unset runs all of them. |

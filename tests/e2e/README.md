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
| `LITE_E2E_SERVER_LOG` | Append the server's log here. Each test file starts its own server, and they all append to this file. Defaults to the temp directory, which teardown deletes. |

The suite prints push, pull and live round-trip latencies at the end.

`live-latency.e2e.test.ts` runs on its own server and accounts. A friend completes a set and pushes, 40 times, and it times push start to the set landing in the other friend's store. It prints p50/p95 for that, for the `changed` frame, for the pull and for applying the page, then fails if p50 is over 50 ms or p95 is over 120 ms, or if any sample cost the friend more than one pull. Each sample waits out the server's 1 s per-owner throttle so it measures the first `changed`, which is what a set every few minutes gets. `LITE_E2E_LIVE_ITERATIONS`, `LITE_E2E_LIVE_P50_BUDGET_MS` and `LITE_E2E_LIVE_P95_BUDGET_MS` override the count and the budgets.

## Layout

- `harness.ts` starts and stops the server and database.
- `client.ts` has `Device`, the wire recorder and small REST helpers for the account and friend routes that core doesn't wrap.
- `live-latency.e2e.test.ts` is the live latency gate described above.
- `sync.e2e.test.ts` is the scenarios. They run in order on one server, and later steps use the accounts and workouts that earlier steps made.

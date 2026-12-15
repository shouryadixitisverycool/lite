# lite server

Go + PostgreSQL. One binary, one database. Right now it only serves health checks and version info. Accounts, sync and friends come in later PRs.

## Run with Docker

To self-host a released version, see [deploy/README.md](../deploy/README.md). This section builds from source, from the repo root:

```sh
cp .env.example .env        # set POSTGRES_PASSWORD
docker compose up -d --build
curl localhost:8080/readyz  # {"status":"ok"}
```

The server applies database migrations on startup. Data lives in the `pgdata` volume, so `docker compose down` keeps it and `docker compose down -v` deletes it.

The image builds for `linux/amd64` and `linux/arm64`, so a Raspberry Pi 4 or 5 running a 64-bit OS works.

## Run locally

You need Go 1.27 and a PostgreSQL you can reach. Using Docker for the database:

```sh
docker run -d --name lite-pg -e POSTGRES_USER=lite -e POSTGRES_PASSWORD=lite \
  -p 127.0.0.1:5432:5432 postgres:18

cd server
LITE_DATABASE_URL='postgres://lite:lite@localhost:5432/lite?sslmode=disable' \
LITE_LOG_FORMAT=text go run ./cmd/lite-server
```

## Endpoints

| Route | What it does |
|---|---|
| `GET /healthz` | 200 while the process is up. Doesn't touch the database, so a database outage won't get the container restarted. |
| `GET /readyz` | 200 if the database answers a ping within 2s, 503 if it doesn't. |
| `GET /v1/meta` | `{"version", "commit", "protocolVersion", "minProtocolVersion"}`. Apps check this at launch, because phones can run older builds than the server. |

Every response carries an `X-Request-ID` header. The server reuses the incoming one if it's up to 64 characters of `[A-Za-z0-9._-]`, so IDs from a reverse proxy show up in the logs.

## Configuration

| Variable | Default | Notes |
|---|---|---|
| `LITE_DATABASE_URL` | (required) | `postgres://user:pass@host:5432/db?sslmode=disable`. pgx pool options such as `pool_max_conns=10` go in the query string. |
| `LITE_HTTP_ADDR` | `:8080` | Public API listener. |
| `LITE_ADMIN_ADDR` | (off) | pprof listener, e.g. `127.0.0.1:6060`. Must use a different port from `LITE_HTTP_ADDR`. Don't expose it to the internet. |
| `LITE_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. Successful `/healthz` and `/readyz` requests log at `debug`. |
| `LITE_LOG_FORMAT` | `json` | `json` or `text`. |
| `LITE_SHUTDOWN_TIMEOUT` | `15s` | How long in-flight requests get after SIGTERM. Keep it below compose's `stop_grace_period` (20s). |

The server checks all of them at startup and prints every problem at once.

The binary has two subcommands besides the default "serve": `lite-server healthcheck` (used by the Docker `HEALTHCHECK`, since the image has no shell or curl) and `lite-server version`.

## Profiling

```sh
LITE_ADMIN_ADDR=127.0.0.1:6060 go run ./cmd/lite-server
go tool pprof http://127.0.0.1:6060/debug/pprof/heap
```

In Docker, uncomment `LITE_ADMIN_ADDR` and the `127.0.0.1:6060:6060` port line in `docker-compose.yml`.

## Tests

```sh
cd server
go test ./...                 # unit tests; database tests skip
```

Integration tests need a PostgreSQL role that can create databases. Each test makes its own database and drops it afterwards.

```sh
export LITE_TEST_DATABASE_URL='postgres://lite:lite@localhost:5432/lite?sslmode=disable'
go test -race ./...
```

Lint with [golangci-lint](https://golangci-lint.run) v2: `golangci-lint run ./...`.

## Migrations

SQL files in `internal/db/migrations/`, named `NNNN_description.sql`, embedded in the binary. Forward only. On startup the server takes a Postgres advisory lock, applies the files it hasn't seen in order, each in its own transaction, and records them in `schema_migrations` with a SHA-256 of the file. Migrations don't count against the 60s wait for the database, so a slow one isn't killed halfway.

It refuses to start if:

- a migration that was already applied has been edited (write a new one instead),
- a new file is numbered below one that's already applied, or
- the database has an unknown migration numbered below this build's newest, meaning the two have diverged.

If the database is only ahead of the binary, because you rolled back the image after an upgrade, the server logs a warning and starts. That's safe as long as each migration keeps the previous release working. The rules are in [internal/db/migrations/README.md](internal/db/migrations/README.md).

## Releasing

Releases come from `main`. Push a tag `server-vX.Y.Z` on a commit that's already on GitHub's `main`:

```sh
git switch main && git pull
git tag -a server-v0.2.0 -m "server 0.2.0"
git push origin server-v0.2.0
```

[`.github/workflows/server-release.yml`](../.github/workflows/server-release.yml) then builds for amd64 and arm64, pushes `ghcr.io/shouryadixitisverycool/lite-server` as `0.2.0`, `0.2` and `latest`, and creates a GitHub release with generated notes and `deploy/docker-compose.yml` and `env.example` attached, which is where [deploy/README.md](../deploy/README.md) downloads them from. A tag like `server-v0.2.0-rc.1` pushes only `0.2.0-rc.1` and makes a prerelease.

The workflow refuses a tag that isn't on `main`, a tag that already has a release (tag a new patch version instead of re-running one), and a tag on a commit that already contains a higher release, such as `server-v0.1.5` on a commit after `server-v0.2.0`. A patch to an older line can only go on a `main` commit from before the newer release. It moves `0.1` but not `latest`.

Push one tag at a time. Tag runs queue behind each other, but GitHub keeps only one waiting run, so a third tag pushed at once cancels the second. Re-run a cancelled one; nothing was published for it.

Every push to `main` that touches `server/` also pushes `edge` and `sha-<commit>`. Don't run those on a server you care about.

Once, before the first tag: GHCR creates the package as private the first time the workflow pushes (the first merge to `main` after this workflow lands pushes `edge`). Open [the package settings](https://github.com/users/shouryadixitisverycool/packages/container/lite-server/settings) and change the visibility to public under Danger Zone. The release job checks this anonymously and fails before creating the release if the image isn't public. After fixing it, use "Re-run failed jobs" on the workflow run. That re-runs only `release`, not `publish`.

Before tagging, check that the new release's migrations follow [the rollback rules](internal/db/migrations/README.md). If a release needs anything beyond `pull` and `up -d`, say so at the top of its release notes.

## Layout

```
cmd/lite-server/    main: env, signals, subcommands
internal/app/       wires everything together, runs and stops the listeners
internal/config/    LITE_* env vars
internal/db/        pgx pool, migration runner, migrations/
internal/httpapi/   routes, handlers, middleware
internal/admin/     pprof routes
internal/version/   build version and protocol version
internal/dbtest/    throwaway databases for tests
```

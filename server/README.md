# lite server

Go + PostgreSQL. One binary, one database. It serves health checks, version info, accounts, device sign-in, sync push/pull, friend invites, the live WebSocket hub, and push notifications.

## Run with Docker

To self-host a released version, see [deploy/README.md](../deploy/README.md). This section builds from source, from the repo root:

```sh
cp .env.example .env        # set POSTGRES_PASSWORD
docker compose up -d --build
curl localhost:8080/readyz  # {"status":"ok"}
```

The server applies database migrations on startup. Data lives in the `pgdata` volume, so `docker compose down` keeps it and `docker compose down -v` deletes it.

The image builds for `linux/amd64` and `linux/arm64`, so a Raspberry Pi 4 or 5 running a 64-bit OS works.

## First account

Sign-up needs a server invite code, so strangers who find your server can't make accounts. To get the first code, run this on the server:

```sh
docker compose exec server /lite-server admin invite
# RTBBE-B2JH4-7ENXH-7EBW8
# https://lite.example.com/join/RTBBE-B2JH4-7ENXH-7EBW8
# valid until 2026-12-22T12:24:55Z, single use
```

The first line is the code. With `LITE_PUBLIC_URL` set, the second is a link, `https://lite.example.com/join/<code>`, that opens the app with the server and the code filled in. Without it, type the server and the code into the app.

After that, anyone with an account can make sign-up invites in the app (`POST /v1/server-invites`). The new person and whoever invited them become friends, unless "Add as friend" was off. Run `admin invite` again whenever you need another code yourself; it doesn't need an account.

The CLI prints a code rather than creating a user so there's one way to make an account, and your password never goes through a shell or its history.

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

### Accounts

Every `/v1/*` route except `/v1/meta` requires `X-Lite-Protocol: <n>`. Missing or newer versions get `400 {"error":"protocol_too_new"}`; versions below `minProtocolVersion` get `426 {"error":"protocol_too_old"}`.

Routes marked "token" need `Authorization: Bearer <token>`. A missing, unknown or revoked token gets `401 {"error":"unauthorized"}`.

| Route | Auth | Body | Returns |
|---|---|---|---|
| `POST /v1/register` | none | `{"inviteCode", "username", "password", "device": {"name", "platform"}}` | `201 {"user": {"id", "username", "createdAt"}, "deviceId", "token"}` |
| `POST /v1/login` | none | `{"username", "password", "device": {"name", "platform"}}` | `200`, same as register |
| `POST /v1/logout` | token | | `204`. Revokes this device's token. |
| `GET /v1/me` | token | | `{"id", "username", "createdAt", "deviceId"}` |
| `GET /v1/devices` | token | | `{"devices": [{"id", "name", "platform", "createdAt", "lastSeenAt", "current"}]}`, newest first |
| `DELETE /v1/devices/{id}` | token | | `204`. That device's token stops working at once. `404` if it isn't yours. |
| `POST /v1/server-invites` | token | `{"addFriend"}`, optional | `201 {"code", "url", "expiresAt", "addFriend"}`. With `addFriend` false, signing up with the code doesn't make the two of you friends. Left out, it's true. Servers up to 0.5.3 always make friends and don't send `addFriend` back. `url` is the `/join/<code>` link. Servers up to 0.3.0 don't send it. |

### Sync, friends and live updates

Full contract and field rules live in [docs/sync-protocol.md](../docs/sync-protocol.md) and [docs/sync/](../docs/sync/). Responses of 1 KiB or more are gzipped when `Accept-Encoding: gzip` is sent (WebSocket upgrades are never compressed). Sync handlers enforce a 10 s request deadline and a 5 s Postgres `statement_timeout`.

| Route | Auth | Purpose |
|---|---|---|
| `POST /v1/sync/push` | token | Apply up to 200 field-patch or delete ops (1 MiB body cap, 16 KiB per-op `fields` cap) in one serialized per-user transaction. |
| `GET /v1/sync/pull` | token | Fetch visible changes since `cursor` (`limit` default 1,000, max 2,000) in a `REPEATABLE READ` snapshot. |
| `GET /v1/live` | token | WebSocket nudge channel (`hello` and coalesced `changed` frames). Closes with `4400`, `4426`, or `4401` on handshake check failures. |
| `POST /v1/invites` | token | Create a single-use friend invite valid for 7 days (`201 {"token", "url", "expiresAt"}`). |
| `GET /v1/invites/{token}` | token | See who made a friend invite before accepting it (`200 {"inviter": {"userId", "displayName"}}`). `404` unknown, `410` expired or used by someone else. |
| `POST /v1/invites/{token}/accept` | token | Accept a friend invite (`200 {"friend": {"userId", "displayName"}}`). Concurrent retries from the same user return `200`. |
| `DELETE /v1/friends/{userId}` | token | Remove a mutual friendship and every reaction and comment either person left on the other's workouts (`204`). |
| `GET /join/{code}` | none | A page that opens the app at `lite://join?server=<origin>&code=<code>` and links to the app download. It never looks the code up, so opening or previewing it doesn't use the code. `404` if it isn't shaped like a code. |
| `GET /i/{token}` | none | Redirects `302` to `lite://invite?server=<origin>&token=<token>`. |

### Push notifications

[docs/push-notifications.md](../docs/push-notifications.md) explains when alerts go out and what's in them. These routes work the same for every protocol version. `404` means the server is from before push.

| Route | Auth | Body | Returns |
|---|---|---|---|
| `GET /v1/push` | token | | `{"enabled", "firebase", "categories"}`. `firebase` is `{"projectId", "appId", "apiKey", "senderId"}`, or `null` when push is off. `categories` maps each category to on or off for this user. |
| `PUT /v1/push/token` | token | `{"token", "kinds"}` | `204`. Sets this device's push token. `kinds` lists the categories the app can show, at most 64 names of 1 to 64 bytes. Left out, it means the first five. `[]` means none. `409 push_off` when push is off. Signing out or revoking the device deletes it. |
| `PATCH /v1/push/categories` | token | `{"friendPr": false}` | `200`, same as `GET /v1/push`. Categories left out don't change. |

### Notes

- Usernames are 3 to 32 of `a-z`, `0-9` and `_`. The server lowercases them, so `Sam` and `sam` are the same account. We use usernames rather than email because the server never sends mail, so an email address would only be one more piece of personal data to store.
- Passwords are 8 to 128 characters, no other rules. They're hashed with argon2id (19 MiB, 2 passes, 1 lane), about 50 to 70 ms on a Pi 5. The reasoning is in `internal/accounts/password.go`.
- `platform` is `ios`, `android` or `other`. `name` is 1 to 64 characters, shown in the device list.
- Each login makes a new device and token. The token is 32 random bytes; the server stores only its SHA-256. Tokens don't expire. Sign out a lost phone from another device's device list.
- Invite codes are single use and last 7 days. Each user can make 10 a week, used or not. Revoking a device, or logging out on it, deletes the unused codes it made. That's how you kill codes made from a stolen phone, and it means a code you already sent a friend stops working if you log out on the phone that made it.
- Login is rate limited per client IP and per username, in memory. Register is rate limited per client IP. Over the limit you get `429` with `Retry-After`. Behind a reverse proxy, set `LITE_TRUSTED_PROXIES` or every client shares the proxy's IP. Under Docker's default userland proxy, published-port connections arrive from the bridge gateway IP, so all clients share one IP bucket unless you put a reverse proxy in front or set `userland-proxy: false` on the Docker daemon.
- Passwords and tokens travel in plain HTTP unless something in front adds TLS. Before opening the port beyond your home network, put a TLS proxy such as Caddy in front and don't forward 8080 itself.

Errors look like `{"error": "<code>", "message": "<text for people>"}`. Apps switch on `error`.

| Status | `error` | When |
|---|---|---|
| 400 | `invalid_request` | Malformed JSON or a field fails validation. `message` says which. |
| 401 | `unauthorized` | Bad or missing token |
| 401 | `invalid_credentials` | Wrong username or password. Same response whether or not the username exists. |
| 403 | `invalid_invite` | Invite code unknown, expired or used |
| 404 | `not_found` | |
| 409 | `username_taken` | Only reachable with a valid invite code, so it can't be used to list usernames |
| 409 | `too_many_invites` | 10 codes made in the last 7 days |
| 413 | `too_large` | Body over 16 KiB |
| 429 | `rate_limited` | See `Retry-After` |
| 503 | `unavailable` | Database error while checking a token. Retry; don't sign out. |

Every response carries an `X-Request-ID` header. The server reuses the incoming one if it's up to 64 characters of `[A-Za-z0-9._-]`, so IDs from a reverse proxy show up in the logs.

The server redacts sign-up and friend invite paths (`/join/...`, `/i/...`, `/v1/invites/...`) in its logs, since those codes and tokens are secrets until used. The bundled Caddy does the same. Another proxy in front may write the full path to its own access log.

## Configuration

| Variable | Default | Notes |
|---|---|---|
| `LITE_DATABASE_URL` | (required) | `postgres://user:pass@host:5432/db?sslmode=disable`. pgx pool options such as `pool_max_conns=10` go in the query string. |
| `LITE_HTTP_ADDR` | `:8080` | Public API listener. |
| `LITE_ADMIN_ADDR` | (off) | pprof listener, e.g. `127.0.0.1:6060`. Must use a different port from `LITE_HTTP_ADDR`. Don't expose it to the internet. |
| `LITE_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. Successful `/healthz` and `/readyz` requests log at `debug`. |
| `LITE_LOG_FORMAT` | `json` | `json` or `text`. |
| `LITE_SHUTDOWN_TIMEOUT` | `15s` | How long in-flight requests get after SIGTERM. Keep it below compose's `stop_grace_period` (20s). |
| `LITE_TRUSTED_PROXIES` | (none) | Comma-separated IPs or CIDRs of your reverse proxy. For requests from them, the client IP for rate limits is the last `X-Forwarded-For` entry. Anyone who can connect from one of these addresses can fake their IP, so list only the proxy. In Docker, a host proxy reaches the container from the compose network's gateway (usually in `172.16.0.0/12`), and so does every connection to a published port, so also publish the port on `127.0.0.1` only. |
| `LITE_LIVE_PING_INTERVAL` | `30s` | How often `/v1/live` pings each socket, at most `30s`. Leave it alone in production; the chaos tests shorten it. |
| `LITE_PUBLIC_URL` | (derived) | External origin (`https://lite.example.com`) used in sign-up and friend invite links. `admin invite` prints a link only when it's set. When unset, the server derives the origin from the request (`X-Forwarded-Proto` is respected from `LITE_TRUSTED_PROXIES`, or from loopback/private proxy peers when `LITE_TRUSTED_PROXIES` is empty). |
| `LITE_FIREBASE_DIR` | (off) | Folder with `service-account.json` and `google-services.json`, which turn on push notifications. The compose files set it to `/firebase`. Without the files, push is off and the log says so once. With broken files, push is off, the log says why, and the rest of the server runs. Setup is in [deploy/README.md](../deploy/README.md#notifications). |

The server checks all of them at startup and prints every problem at once.

The binary has three subcommands besides the default "serve": `lite-server healthcheck` (used by the Docker `HEALTHCHECK`, since the image has no shell or curl), `lite-server version`, and `lite-server admin invite` (see [First account](#first-account)).

## Profiling

```sh
LITE_ADMIN_ADDR=127.0.0.1:6060 go run ./cmd/lite-server
go tool pprof http://127.0.0.1:6060/debug/pprof/heap
```

In Docker, set `LITE_ADMIN_ADDR=:6060` in `.env` and uncomment the `127.0.0.1:6060:6060` port line in `docker-compose.yml`.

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
internal/accounts/  users, devices and tokens, invite codes, password hashing
internal/sync/      push, pull, friendships, invites, applied_ops purge
internal/push/      push notifications: rules, worker, Firebase sender
internal/live/      in-memory WebSocket hub and friend graph cache
internal/ratelimit/ in-memory token buckets for login and register
internal/admin/     pprof routes
internal/version/   build version and protocol version
internal/dbtest/    throwaway databases for tests
```

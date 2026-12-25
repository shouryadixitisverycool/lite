# Self-hosting the lite server

This runs the lite server on your own machine for you and your friends. You don't need the source code or any programming tools. You need:

- A Linux machine that stays on: a cheap VPS (1 GB of RAM is plenty) or a Raspberry Pi 4 or 5 running a **64-bit** OS.
- A domain name, so phones can reach the server over HTTPS from anywhere. A subdomain you already own works (`lite.example.com`), or a free one from [DuckDNS](https://www.duckdns.org).
- Ports 80 and 443 reachable from the internet. On a VPS that's usually already true. At home, forward both ports on your router to the Pi.

Every command below runs on the server machine, over SSH if it's a VPS.

## Install

1. Install Docker. This is Docker's official script and works on Debian, Ubuntu and Raspberry Pi OS:

   ```sh
   curl -fsSL https://get.docker.com | sudo sh
   ```

   Check it worked with `sudo docker compose version`.

2. Make a folder and download the two files you need from the latest release:

   ```sh
   mkdir ~/lite && cd ~/lite
   curl -fsSLo docker-compose.yml https://github.com/shouryadixitisverycool/lite/releases/latest/download/docker-compose.yml
   curl -fsSLo .env https://github.com/shouryadixitisverycool/lite/releases/latest/download/env.example
   ```

3. Set a database password and your domain:

   ```sh
   chmod 600 .env
   sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" .env
   nano .env    # set LITE_DOMAIN=lite.example.com, then Ctrl+O, Enter, Ctrl+X
   ```

   In the same file, remove the `#` before `LITE_PUBLIC_URL` and set it to `https://lite.example.com`. Then your first invite is a link.

   Moving from another machine? Skip this step and copy your old `.env` into `~/lite` instead. It has to be there before step 5, because PostgreSQL only takes the password the first time it starts.

4. Point your domain at the machine. In your DNS provider, add an `A` record for `lite.example.com` with the machine's public IP address (`curl -4 ifconfig.me` prints it). Wait until `ping -c 1 lite.example.com` shows that address.

5. Start everything:

   ```sh
   sudo docker compose up -d
   ```

   The first start downloads about 250 MB (mostly PostgreSQL) and can take a few minutes on a Pi.

6. Check it from your laptop or phone browser: `https://lite.example.com/v1/meta` should show something like `{"version":"0.1.0", ...}`. In the app, the server address is `https://lite.example.com`.

If the page doesn't load, `sudo docker compose logs caddy` usually says why: most often the DNS record isn't live yet, or port 80 or 443 is blocked.

The `caddy` container gets a free certificate from Let's Encrypt and renews it on its own. It runs because `.env` has `COMPOSE_PROFILES=https`.

### Without a domain

For trying it out on your home network only: in `.env`, delete the `COMPOSE_PROFILES=https`, `LITE_TRUSTED_PROXIES` and `LITE_PUBLIC_URL` lines and add `LITE_PUBLISH=8080`, then run `sudo docker compose up -d`. If you'd already started it with HTTPS, run `sudo docker compose --profile https rm -sf caddy` first, because Compose stops managing Caddy once the line is gone and it would keep running. The server is then at `http://<the machine's local IP>:8080`. This is plain HTTP, so don't open port 8080 to the internet. Passwords and workouts would travel unencrypted.

## What's running

| Container | What it does |
|---|---|
| `server` | The lite server. Listens on port 8080, reachable only from this machine unless you change `LITE_PUBLISH`. |
| `db` | PostgreSQL. Your data lives in the Docker volume `lite_pgdata`, which survives restarts, updates and `docker compose down`. |
| `backup` | Dumps the database into `./backups` once a day. |
| `caddy` | HTTPS. Only runs when `.env` has `COMPOSE_PROFILES=https`. |

All of them restart on their own after a crash or a reboot. Useful commands, run from `~/lite`:

```sh
sudo docker compose ps                  # what's running and whether it's healthy
sudo docker compose logs -f server      # follow the server log (Ctrl+C to stop)
sudo docker compose restart server
```

## Notifications

Optional. Friends' Android phones can get an alert when someone starts training, finishes a workout, hits a PR or reacts. Alerts travel through Firebase Cloud Messaging, Google's free push service, so you need a Google account. Nobody installs or rebuilds anything: the app gets the settings from your server. iPhones don't get alerts yet.

Google sees random IDs and the time of each alert, never names or workouts. [What Google sees](../docs/push-notifications.md#what-google-sees) has the full list.

You need lite server and app releases that have this feature. If you installed the server before it, download `docker-compose.yml` again (step 2 of Install, without the `.env` line) and [update](#update) first.

1. Open the [Firebase console](https://console.firebase.google.com), choose to create a project, and give it any name. Turn Google Analytics off when it asks. lite doesn't use it. The free Spark plan is enough.
2. On the project's overview page, add an Android app. Enter `app.lite` as the package name, exactly. Leave the nickname and the SHA-1 empty.
3. Download `google-services.json` when it offers it. Skip the steps after that about changing the app's code.
4. Open Project settings (the gear), then the Service accounts tab, and choose "Generate new private key". Rename the downloaded file to `service-account.json`. It's a secret: anyone who has it can send notifications to your friends' phones. Don't put it in a chat or a repository.
5. Copy both files to the server from your laptop:

   ```sh
   scp google-services.json service-account.json you@your-server:
   ```

6. On the server, move them into the `firebase` folder and let only the lite server read them. The server runs as user 65532.

   ```sh
   cd ~/lite
   sudo mkdir -p firebase
   sudo mv ~/google-services.json ~/service-account.json firebase/
   sudo chown -R 65532:65532 firebase
   sudo chmod 700 firebase
   sudo chmod 400 firebase/google-services.json firebase/service-account.json
   sudo docker compose up -d
   sudo docker compose restart server
   sudo docker compose logs server | grep "push notifications"
   ```

   The last line should say `push notifications are on`. If it says they're off, it also says why, for example that the two files are swapped.

7. On each phone, open lite. If alerts are blocked, Settings, Notifications has a "Turn on" button. That's also where each person picks which alerts they get.

To turn notifications off, delete the two files and restart the server. To move to another Firebase project, replace both files and restart. Phones switch over within an hour of being used.

The daily backup doesn't include the `firebase` folder. If you lose it, download the files from the Firebase console again. If the key leaks, delete it in the Google Cloud console under IAM & Admin, Service Accounts, then make a new one with step 4.

If the log says `fcm: 403 PERMISSION_DENIED`, open Project settings, Cloud Messaging in Firebase and check that "Firebase Cloud Messaging API (V1)" is enabled.

## Update

```sh
cd ~/lite
sudo docker compose pull
sudo docker compose up -d
```

The server updates its database on startup. Take a backup first (next section) so you can roll back. Check the [release notes](https://github.com/shouryadixitisverycool/lite/releases) before updating. A release that needs more than this says so at the top.

When a release changes `docker-compose.yml` itself, its notes say so. Download it again (step 2 of Install, without the `.env` line) and keep your `.env`.

By default you get the newest release. To stay on one version, set it in `.env`, for example `LITE_VERSION=0.3.1`. You then get no updates until you change it.

## Back up

The `backup` container writes a file like `backups/lite-20261215-030000.dump` every 24 hours and deletes ones older than 14 days. Change that with `LITE_BACKUP_INTERVAL` and `LITE_BACKUP_KEEP_DAYS` in `.env`. It also takes one every time the container starts. Check it's working:

```sh
cd ~/lite
sudo docker compose logs backup
sudo ls -lh backups
```

To take one right now, for example before an update:

```sh
cd ~/lite
(umask 077; sudo docker compose exec -T db pg_dump -U lite -d lite --format=custom > lite-manual.dump)
```

`umask 077` makes the file readable only by you, since it holds everything in the database.

**Copy backups off the machine.** They're on the same disk as the database, so a dead SD card or a deleted VPS takes both. Once a week is enough. The files belong to root and only root can read them, because they contain everything in the database, so first pack them into a file you own. On the server:

```sh
cd ~/lite
sudo sh -c 'umask 077; tar -czf lite-backups.tar.gz backups' && sudo chown "$USER" lite-backups.tar.gz
```

Then on your laptop:

```sh
scp you@your-server:lite/lite-backups.tar.gz .
```

To restore from that copy, send it back from your laptop and unpack it on the server:

```sh
scp lite-backups.tar.gz you@your-server:lite/     # on your laptop
cd ~/lite && sudo tar -xzf lite-backups.tar.gz     # on the server
```

That puts the `.dump` files back in `~/lite/backups`, where the next section expects them.

## Restore

This replaces everything in the database with the backup. Anything logged after the backup was taken is lost.

```sh
cd ~/lite
sudo docker compose stop server backup
sudo docker compose exec -T db dropdb -U lite --force lite
sudo docker compose exec -T db createdb -U lite lite
sudo cat backups/lite-20261215-030000.dump | sudo docker compose exec -T db pg_restore -U lite -d lite --no-owner --single-transaction --exit-on-error
sudo docker compose up -d
```

Use the file name of the backup you want (`sudo ls -lt backups` lists them, newest first). After a fresh install or rebuild, skip any dumps dated from when the new install started, because those are backups of an empty database. Pick the newest file from your tarball instead. For a manual dump, use `lite-manual.dump` in place of `backups/...`. If you changed `POSTGRES_USER` or `POSTGRES_DB` in `.env`, put those in place of `lite` after `-U` and after `-d` / at the end of `dropdb` and `createdb`.

If `pg_restore` prints an error, nothing was restored (it runs as one transaction), and the database is empty. Fix the problem and run the `dropdb`, `createdb` and `pg_restore` lines again.

### Move to a new machine

1. Follow Install on the new machine with your old `.env` (see step 3).
2. Copy `lite-backups.tar.gz` over and unpack it in `~/lite`, as in "Copy backups off the machine" above.
3. Run the restore steps above with the newest file **from the old machine**. Check the dates with `sudo ls -lt backups` and skip any empty startup dumps made on the new machine.

## Roll back one version

If an update breaks something, go back to the release you had before. Say you were on 0.3.1 and updated to 0.4.0:

```sh
cd ~/lite
nano .env               # set LITE_VERSION=0.3.1 (remove the # in front if there is one)
sudo docker compose up -d
```

This keeps your data, including anything logged on 0.4.0. Every database change in lite is written so the previous release still works with it ([the rules](../server/internal/db/migrations/README.md)), and the server logs a warning about the newer database and starts anyway.

Going back more than one release isn't guaranteed to work. If you need to, restore a backup taken while you were on that version.

When the fix is out, put a `#` back in front of the `LITE_VERSION` line in `.env` and [update](#update).

## Behind a reverse proxy

If you already run a reverse proxy on this machine, such as Caddy, nginx, Traefik or `tailscale serve`, first stop and remove the bundled Caddy so it does not hold ports 80 and 443:

```sh
cd ~/lite
sudo docker compose --profile https rm -sf caddy
```

Next, delete `COMPOSE_PROFILES=https` from `.env`, check the two proxy variables below, and apply the change with `sudo docker compose up -d`:

- `LITE_TRUSTED_PROXIES`: comma-separated IPs or CIDRs for your proxy. In Docker, a proxy on the host reaches the container through the compose bridge gateway, usually in `172.16.0.0/12`. Without this, every client arrives as that gateway IP and shares one login and registration rate-limit bucket. Keep `LITE_PUBLISH` bound to `127.0.0.1` whenever this is set, or direct callers can spoof `X-Forwarded-For`. The bundled `.env.example` already sets `172.16.0.0/12` for both bundled Caddy and host proxies. If your Docker daemon uses a custom address pool outside `172.16.0.0/12`, inspect `lite_default` with `docker network inspect lite_default` and put that subnet here.
- `LITE_PUBLIC_URL`: the external `https://` origin, scheme and host with optional port and no path, that the server puts into sign-up and friend invite links. `admin invite` needs it to print a link. Also set this if your proxy does not send `X-Forwarded-Proto: https` or rewrites `Host`.

### Tailscale serve

Pick a free local port, such as `8080`, or another port if `8080` is busy. In `.env`, delete `COMPOSE_PROFILES=https` and set:

```sh
LITE_PUBLISH=127.0.0.1:<port>
LITE_TRUSTED_PROXIES=172.16.0.0/12
LITE_PUBLIC_URL=https://<machine>.<tailnet>.ts.net:<port>
```

Start the server with `sudo docker compose up -d`, then expose it over HTTPS on your tailnet:

```sh
tailscale serve --bg --https=<port> http://127.0.0.1:<port>
```

To serve on the default HTTPS port 443 instead, keep `LITE_PUBLISH=127.0.0.1:8080`, set `LITE_PUBLIC_URL=https://<machine>.<tailnet>.ts.net` without a port, and run `tailscale serve --bg --https=443 http://127.0.0.1:8080`.

### Caddy, nginx or Traefik

For a Caddy you already run on the host, add this to your Caddyfile:

```
lite.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

Keep `LITE_TRUSTED_PROXIES=172.16.0.0/12` in `.env`, and set `LITE_PUBLIC_URL=https://lite.example.com` if you want to pin the invite origin.

Nginx and Traefik work the same way. Point the proxy at `127.0.0.1:8080`, forward `Host`, `X-Forwarded-For` and `X-Forwarded-Proto`, and enable WebSocket upgrades for `/v1/live`. In nginx, also set `large_client_header_buffers 4 64k;`. The pull cursor is part of the URL and grows with each friend, and nginx's default refuses URLs over 8 KiB, which someone with about 60 friends reaches. The server sets `X-Request-ID` on every response and reuses one from the proxy if it sends one, so the two logs line up.

Sign-up and friend invite links carry one-time secrets in their paths (`/join/`, `/i/`, and `/v1/invites/`). The server and the bundled Caddy keep them out of their logs. If your own proxy writes access logs, turn them off for those paths.

## Remove

```sh
cd ~/lite
sudo docker compose down      # stops it, keeps your data
sudo docker compose down -v   # stops it and DELETES the database
```

`down -v` doesn't touch `./backups`.

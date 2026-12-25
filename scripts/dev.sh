#!/usr/bin/env bash
# Sets up a local dev environment and starts the app's web preview:
#
#   ./scripts/dev.sh
#
# It installs the pnpm packages, runs the server and Postgres in Docker, prints
# a sign-up code while the server has no accounts, and starts Expo. Running it
# again is safe: it keeps your .env and your database, and picks up code changes.
#
# Works with the bash 3.2 that macOS ships.
set -euo pipefail
cd "$(dirname "$0")/.."

say() { printf '\n==> %s\n' "$*"; }
die() {
  printf '\n' >&2
  printf '%s\n' "$@" >&2
  exit 1
}

missing=()
if ! command -v node >/dev/null; then
  missing+=("Node 24 or later: https://nodejs.org/en/download")
elif [ "$(node -p 'parseInt(process.versions.node, 10)')" -lt 24 ]; then
  missing+=("Node 24 or later, you have $(node -v): https://nodejs.org/en/download")
fi

# pnpm 10 and later switch to the version pinned in package.json, and so does
# Corepack. An older pnpm doesn't, and would rewrite the lockfile.
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
if command -v pnpm >/dev/null; then
  pnpm=(pnpm)
  pnpm_version=$(pnpm --version)
  if [ "${pnpm_version%%.*}" -lt 10 ]; then
    missing+=("pnpm 10 or later, you have $pnpm_version: https://pnpm.io/installation")
  fi
elif command -v corepack >/dev/null; then
  pnpm=(corepack pnpm)
else
  missing+=("pnpm: https://pnpm.io/installation")
fi

if ! command -v docker >/dev/null; then
  missing+=("Docker: https://docs.docker.com/get-started/get-docker/")
elif ! docker compose version >/dev/null 2>&1; then
  missing+=("Docker Compose v2: https://docs.docker.com/compose/install/")
elif ! docker_error=$(docker info 2>&1 >/dev/null); then
  missing+=("A Docker you can reach. Start it, or on Linux see https://docs.docker.com/engine/install/linux-postinstall/
    Docker said: $docker_error")
fi

if [ ${#missing[@]} -gt 0 ]; then
  printf 'Install or fix these, then run this again:\n' >&2
  printf '  - %s\n' "${missing[@]}" >&2
  exit 1
fi

if [ -e .env ]; then
  say "Keeping your .env"
else
  # Postgres sets its password when it first creates the database, so a new
  # password can't open a database that an earlier clone left behind.
  project=${COMPOSE_PROJECT_NAME:-lite-dev}
  volume="${project}_pgdata"
  if docker volume inspect "$volume" >/dev/null 2>&1; then
    die "There is no .env here, but Docker already has a dev database, in the volume $volume." \
      "If it's from another clone, copy that clone's .env here to use the same database." \
      "If you don't need its data, delete it with: docker compose -p $project down -v"
  fi
  say "Creating .env with a random database password"
  password=$(node -p 'crypto.randomBytes(24).toString("hex")')
  # The project name keeps this apart from a lite server you host on the same
  # computer, which is called "lite".
  (umask 077 && {
    sed "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$password/" .env.example
    printf '\n# Added by scripts/dev.sh.\nCOMPOSE_PROJECT_NAME=%s\n' "$project"
  } >.env)
fi

# An .env you wrote yourself may use the name of a server that runs from another folder.
project=$(docker compose config | sed -n 's/^name: //p')
folders=$(docker ps -a --filter "label=com.docker.compose.project=$project" \
  --format '{{.Label "com.docker.compose.project.working_dir"}}' | sort -u)
if [ -n "$folders" ] && [ "$folders" != "$(pwd -P)" ] && [ "$folders" != "$PWD" ]; then
  die "Docker already has a lite server called $project, from another folder:" "$folders" \
    "To run a separate one here, set COMPOSE_PROJECT_NAME and LITE_PORT in .env to something else." \
    "If it's from another clone and you want to use its database, run docker compose down there first."
fi

say "Installing packages"
"${pnpm[@]}" install

say "Starting the server and Postgres in Docker"
docker compose up -d --build --wait || die "The server didn't start. Its log: docker compose logs server" \
  "If port 8080 is taken, set LITE_PORT in .env."
address=$(docker compose port server 8080)
port=${address##*:}

say "The server is at http://localhost:$port"
accounts=$(docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "SELECT count(*) FROM users"')
if [ "$accounts" = 0 ]; then
  echo "It has no accounts yet. Sign up with this code in an Android build of the app:"
  docker compose exec -T server /lite-server admin invite ||
    die "Couldn't make a sign-up code. The server's log: docker compose logs server"
fi
cat <<TEXT
For another sign-up code: docker compose exec server /lite-server admin invite
To stop the server:       docker compose down

The web preview has sample data and doesn't talk to the server.
Open http://localhost:8081 once Expo is ready, or the port Expo says it uses.
Ctrl+C stops it.
TEXT

say "Starting the web preview"
EXPO_PUBLIC_WEB_PREVIEW=1 exec "${pnpm[@]}" --filter @lite/mobile web

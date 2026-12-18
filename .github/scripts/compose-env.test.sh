#!/usr/bin/env bash
# Checks that deploy/docker-compose.yml and docker-compose.yml pass server
# LITE_* config vars through with safe defaults and trust Caddy under the
# bundled https profile. Run: bash .github/scripts/compose-env.test.sh
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$repo_root"

# Clear any LITE_*, POSTGRES_* or COMPOSE_* vars inherited from the caller so
# docker compose only sees what each test writes to its temp env file.
for var in $(compgen -e | grep -E '^(LITE|POSTGRES|COMPOSE)_' || true); do
  unset "$var"
done

tmpdir=$(mktemp -d)
trap 'rm -rf "$tmpdir"' EXIT

fail=0

render() {
  local compose_file=$1
  local env_content=$2
  local env_file="$tmpdir/test.env"
  printf '%s\n' "$env_content" >"$env_file"
  docker compose -f "$compose_file" --env-file "$env_file" config --format json
}

assert_eq() {
  local label=$1
  local got=$2
  local want=$3
  if [[ $got != "$want" ]]; then
    printf 'FAIL %s: got %q, want %q\n' "$label" "$got" "$want" >&2
    fail=1
  else
    echo "ok   $label"
  fi
}

check_env_map() {
  local label=$1
  local json=$2
  shift 2
  local key want got
  while [[ $# -gt 0 ]]; do
    key=$1
    want=$2
    shift 2
    got=$(jq -r --arg k "$key" '.services.server.environment[$k] // "__MISSING__"' <<<"$json")
    assert_eq "$label ($key)" "$got" "$want"
  done
}

# Every LITE_* var loaded in server/internal/config/config.go must be present
# on the server service in both compose files.
mapfile -t config_vars < <(
  grep -oE 'getenv\("LITE_[A-Z0-9_]+"' server/internal/config/config.go |
    sed -E 's/^getenv\("(.*)"$/\1/' |
    sort -u
)
if [[ ${#config_vars[@]} -eq 0 ]]; then
  echo "FAIL could not parse LITE_* vars from server/internal/config/config.go" >&2
  exit 1
fi

for compose_file in deploy/docker-compose.yml docker-compose.yml; do
  defaults_json=$(render "$compose_file" "POSTGRES_PASSWORD=ci-only-password")

  for var in "${config_vars[@]}"; do
    has_key=$(jq -r --arg k "$var" '.services.server.environment | has($k)' <<<"$defaults_json")
    assert_eq "$compose_file defines $var" "$has_key" "true"
  done

  check_env_map "$compose_file defaults" "$defaults_json" \
    LITE_LOG_LEVEL "info" \
    LITE_LOG_FORMAT "json" \
    LITE_TRUSTED_PROXIES "" \
    LITE_PUBLIC_URL "" \
    LITE_SHUTDOWN_TIMEOUT "" \
    LITE_LIVE_PING_INTERVAL "" \
    LITE_ADMIN_ADDR ""

  override_json=$(render "$compose_file" "$(cat <<'EOF'
POSTGRES_PASSWORD=ci-only-password
LITE_LOG_LEVEL=debug
LITE_LOG_FORMAT=text
LITE_TRUSTED_PROXIES=127.0.0.1,172.16.0.0/12
LITE_PUBLIC_URL=https://lite.example.com:8443
LITE_SHUTDOWN_TIMEOUT=10s
LITE_LIVE_PING_INTERVAL=15s
LITE_ADMIN_ADDR=127.0.0.1:6060
EOF
)")

  check_env_map "$compose_file overrides" "$override_json" \
    LITE_LOG_LEVEL "debug" \
    LITE_LOG_FORMAT "text" \
    LITE_TRUSTED_PROXIES "127.0.0.1,172.16.0.0/12" \
    LITE_PUBLIC_URL "https://lite.example.com:8443" \
    LITE_SHUTDOWN_TIMEOUT "10s" \
    LITE_LIVE_PING_INTERVAL "15s" \
    LITE_ADMIN_ADDR "127.0.0.1:6060"
done

# Bundled Caddy profile in deploy/docker-compose.yml.
caddy_default_json=$(render deploy/docker-compose.yml "$(cat <<'EOF'
POSTGRES_PASSWORD=ci-only-password
COMPOSE_PROFILES=https
LITE_DOMAIN=lite.example.com
EOF
)")
assert_eq "deploy https profile starts caddy" \
  "$(jq -r '.services | has("caddy")' <<<"$caddy_default_json")" "true"
check_env_map "deploy https profile defaults" "$caddy_default_json" \
  LITE_TRUSTED_PROXIES "172.16.0.0/12" \
  LITE_PUBLIC_URL ""

caddy_override_json=$(render deploy/docker-compose.yml "$(cat <<'EOF'
POSTGRES_PASSWORD=ci-only-password
COMPOSE_PROFILES=https
LITE_DOMAIN=lite.example.com
LITE_TRUSTED_PROXIES=10.0.0.0/8
EOF
)")
check_env_map "deploy https profile explicit override" "$caddy_override_json" \
  LITE_TRUSTED_PROXIES "10.0.0.0/8"

caddy_empty_json=$(render deploy/docker-compose.yml "$(cat <<'EOF'
POSTGRES_PASSWORD=ci-only-password
COMPOSE_PROFILES=https
LITE_DOMAIN=lite.example.com
LITE_TRUSTED_PROXIES=
EOF
)")
check_env_map "deploy https profile explicit empty" "$caddy_empty_json" \
  LITE_TRUSTED_PROXIES ""

# Rendered with deploy/.env.example (only setting POSTGRES_PASSWORD).
example_env=$(sed 's/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=ci-only-password/' deploy/.env.example)
example_json=$(render deploy/docker-compose.yml "$example_env")
assert_eq "deploy/.env.example starts caddy" \
  "$(jq -r '.services | has("caddy")' <<<"$example_json")" "true"
check_env_map "deploy/.env.example defaults" "$example_json" \
  LITE_TRUSTED_PROXIES "172.16.0.0/12" \
  LITE_PUBLIC_URL ""

exit "$fail"

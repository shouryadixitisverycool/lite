#!/usr/bin/env bash
# Runs the Postgres 18 that CI jobs test against, on localhost:5432 as
# lite/lite/lite (LITE_TEST_DATABASE_URL in the workflows).
#
#   ci-postgres.sh start        pull and start it in the background, return at once
#   ci-postgres.sh start fast   same, with the data dir on tmpfs and fsync off
#   ci-postgres.sh wait         block until it accepts connections
#
# A services: container makes the job wait for the pull and the first health
# check before step one. Starting it from a step lets the pull run while the
# job checks out and sets up Go and Node.
#
# "fast" is for correctness tests that create many databases. It drops
# durability only. Jobs that gate on latency (lite-bench, e2e live latency)
# use the default, so their budgets keep meaning what they were measured
# against.
set -euo pipefail

name=lite-ci-postgres
log=${RUNNER_TEMP:-/tmp}/lite-ci-postgres.log

case ${1:-} in
start)
  args=(-d --name "$name" -p 127.0.0.1:5432:5432
    -e POSTGRES_USER=lite -e POSTGRES_PASSWORD=lite -e POSTGRES_DB=lite)
  pg_args=(-c max_connections=200)
  if [ "${2:-}" = fast ]; then
    args+=(--tmpfs /var/lib/postgresql)
    pg_args+=(-c fsync=off -c synchronous_commit=off -c full_page_writes=off)
  fi
  nohup docker run "${args[@]}" postgres:18 "${pg_args[@]}" >"$log" 2>&1 &
  ;;
wait)
  for _ in $(seq 240); do
    if docker exec "$name" pg_isready -q -h 127.0.0.1 -U lite -d lite 2>/dev/null; then
      exit 0
    fi
    sleep 0.25
  done
  echo "::error::Postgres did not become ready within 60s"
  cat "$log" || true
  docker logs "$name" || true
  exit 1
  ;;
*)
  echo "usage: $0 start [fast] | wait" >&2
  exit 2
  ;;
esac

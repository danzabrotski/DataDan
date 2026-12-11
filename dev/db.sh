#!/usr/bin/env bash
# Manage the DataDan development database (PostgreSQL 16, SSL on, port 54329).
#
#   dev/db.sh up      start it and wait until the sample data is loaded
#   dev/db.sh down    stop it (data is kept)
#   dev/db.sh reset   delete the data and load the sample database again
#   dev/db.sh psql    open psql in the container (extra arguments are passed on)
set -euo pipefail

cd "$(dirname "$0")"
compose=(docker compose -f docker-compose.yml)

wait_healthy() {
  local id status
  id="$("${compose[@]}" ps -q postgres)"
  echo "Waiting for the database (the first start loads ~1M sample rows)..."
  for _ in $(seq 1 300); do
    status="$(docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null || echo unknown)"
    case "$status" in
      healthy)
        echo "Ready: host=localhost port=54329 user=datadan password=datadan dbname=sample (SSL on)"
        return 0
        ;;
      unhealthy)
        echo "The database is unhealthy; see: docker compose -f dev/docker-compose.yml logs postgres" >&2
        return 1
        ;;
    esac
    sleep 2
  done
  echo "Timed out waiting for the database." >&2
  return 1
}

up() {
  "${compose[@]}" up -d
  wait_healthy
}

case "${1:-}" in
  up) up ;;
  down) "${compose[@]}" down ;;
  reset)
    "${compose[@]}" down -v
    up
    ;;
  psql)
    shift
    "${compose[@]}" exec postgres psql -U datadan -d sample "$@"
    ;;
  *)
    echo "usage: $0 up | down | reset | psql [args...]" >&2
    exit 2
    ;;
esac

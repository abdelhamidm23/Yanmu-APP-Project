# Shared helpers for the server scripts in deploy/. Not run on its own.
# shellcheck shell=bash

set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE_DIR="$APP_DIR/.deploy"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/yanmu}"
PASSPHRASE_FILE="${PASSPHRASE_FILE:-$APP_DIR/.backup-passphrase}"
PG_IMAGE="postgres:16-alpine"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\n\033[31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }

# Reads .env into this shell (without printing anything).
load_env() {
  [ -f "$APP_DIR/.env" ] || fail "$APP_DIR/.env is missing. Run deploy/setup-server.sh first."
  set -a
  # shellcheck disable=SC1091
  . "$APP_DIR/.env"
  set +a
  [ "${APP_ENV:-}" = production ] || [ "${APP_ENV:-}" = staging ] || fail 'APP_ENV in .env must be "production" or "staging".'
}

compose() { docker compose --project-directory "$APP_DIR" -f "$APP_DIR/docker-compose.prod.yml" "$@"; }

current_version() { cat "$STATE_DIR/current" 2>/dev/null || true; }
previous_version() { cat "$STATE_DIR/previous" 2>/dev/null || true; }
record() { mkdir -p "$STATE_DIR"; printf '%s %s %s\n' "$(date -u +%FT%TZ)" "$1" "$2" >> "$STATE_DIR/history.log"; }

# Runs a PostgreSQL tool (pg_dump, pg_restore, psql) of the same major version as the database.
# PG_LOCAL_TOOLS=1 uses the tools installed on this machine instead of the container (tests).
pg_tool() {
  if [ "${PG_LOCAL_TOOLS:-}" = 1 ]; then "$@"; return; fi
  local net=()
  # With the database in a container on this server, join its network so "db" resolves.
  if [[ "${COMPOSE_PROFILES:-}" == *local-db* ]]; then net=(--network "yanmu-${APP_ENV}_default"); else net=(--network host); fi
  docker run --rm -i "${net[@]}" -e PGCONNECT_TIMEOUT=15 "$PG_IMAGE" "$@"
}

# Waits until the app answers its health check through the container, up to $1 seconds.
wait_healthy() {
  local seconds="${1:-90}" waited=0
  while [ "$waited" -lt "$seconds" ]; do
    if compose exec -T app curl -fs http://localhost:3000/api/health >/dev/null 2>&1; then return 0; fi
    sleep 3; waited=$((waited + 3))
  done
  return 1
}

# Database owner URL for pg tools. "db" (the local container) is only reachable on the compose network.
owner_url() { printf '%s' "$MIGRATION_DATABASE_URL"; }

need() { command -v "$1" >/dev/null 2>&1 || fail "$1 is not installed. Run deploy/setup-server.sh first."; }

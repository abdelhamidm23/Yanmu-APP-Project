#!/usr/bin/env bash
# Puts a new version of the app on this server (spec §15.2), or the first version on a new one.
#
#   deploy/deploy.sh                 the latest approved version (GitHub main)
#   deploy/deploy.sh v1.2.0          a tag, branch or commit
#
# What it does, in order. It stops at the first problem, before the running app is touched:
#   1. Fetches the version from GitHub and checks the settings in .env are safe.
#   2. Builds the new image (3 to 6 minutes).
#   3. Production: takes a backup first (deploy/backup.sh). No backup, no update.
#   4. Updates the database (migrations). The old version keeps answering meanwhile.
#      Staging: also refreshes the made-up demo data and the demo accounts.
#   5. Starts the new version and waits for its health check.
#   6. If the new version does not answer, puts the previous one back by itself and says so.
source "$(dirname "$0")/lib.sh"

ref="${1:-origin/main}"
load_env
need docker
need git
cd "$APP_DIR" || exit 1

say "1/6 Fetching $ref"
git fetch --quiet --tags origin
sha="$(git rev-parse --verify --quiet "$ref^{commit}" || git rev-parse --verify --quiet "origin/$ref^{commit}" || true)"
[ -n "$sha" ] || fail "Version \"$ref\" was not found on GitHub."
version="$(git rev-parse --short=7 "$sha")"
old="$(current_version)"
old_sha="$(git rev-parse HEAD)"
[ "$version" != "$old" ] || { say "Version $version is already running. Nothing to do."; exit 0; }
git -c advice.detachedHead=false checkout --quiet --detach "$sha"
restore_checkout() { git -c advice.detachedHead=false checkout --quiet --detach "$old_sha"; }

say "2/6 Building version $version"
export APP_VERSION="$version"
if ! compose build --quiet app; then restore_checkout; fail "The build failed. Nothing was changed; the old version keeps running."; fi
if ! compose run --rm --no-deps -T tools node scripts/ops/check-env.mjs; then
  restore_checkout; fail "Unsafe settings (listed above). Nothing was changed."
fi

if [ "$APP_ENV" = production ]; then
  say "3/6 Backup before the update"
  "$APP_DIR/deploy/backup.sh" || { restore_checkout; fail "The backup failed, so the update did not start. The old version keeps running."; }
else
  say "3/6 Staging: no backup needed (made-up data only)"
fi

if [[ "${COMPOSE_PROFILES:-}" == *local-db* ]]; then compose up -d --wait db; fi

say "4/6 Updating the database"
compose run --rm -T tools pnpm -s db:setup || { restore_checkout; fail "The database update failed. The old version keeps running; send the lines above to the developer."; }
if [ "$APP_ENV" = staging ]; then
  compose run --rm -T tools pnpm -s seed:dev-users --reset
  compose run --rm -T tools pnpm -s seed:demo
fi

say "5/6 Starting version $version"
compose up -d --remove-orphans app caddy

say "6/6 Checking it answers"
if wait_healthy 120; then
  mkdir -p "$STATE_DIR"
  [ -n "$old" ] && printf '%s %s\n' "$old" "$old_sha" > "$STATE_DIR/previous"
  printf '%s\n' "$version" > "$STATE_DIR/current"
  printf '%s\n' "$sha" > "$STATE_DIR/current-sha"
  record deployed "$version"
  # Keep the last 3 images for rollback; remove older ones.
  docker image ls yanmu-app --format '{{.Tag}}' | grep -vxF -e "$version" -e "$old" -e latest | tail -n +2 | xargs -r -I{} docker image rm "yanmu-app:{}" >/dev/null 2>&1 || true
  say "Done: version $version is running at ${BETTER_AUTH_URL}"
else
  record failed "$version"
  if [ -n "$old" ]; then
    say "Version $version did not answer. Putting version $old back."
    restore_checkout
    APP_VERSION="$old" compose up -d app
    wait_healthy 90 && say "Version $old is running again." || say "Version $old did not answer either: see deploy/RUNBOOK.md, incident response."
  fi
  fail "Version $version did not start. Its log: docker compose -f docker-compose.prod.yml logs --tail 100 app"
fi

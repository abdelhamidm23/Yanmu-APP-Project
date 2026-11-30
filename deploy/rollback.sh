#!/usr/bin/env bash
# Puts the previous version of the app back (the one before the last deploy/deploy.sh).
#
#   deploy/rollback.sh
#
# Only the app goes back; the database keeps its data and its newer layout. Most updates only add to
# the database, so the previous version works with it. If the developer's notes for the version say
# its database change cannot be undone, or data looks wrong, restore a backup instead
# (deploy/restore.sh, with the developer).
source "$(dirname "$0")/lib.sh"
load_env
need docker
cd "$APP_DIR" || exit 1

read -r prev prev_sha < "$STATE_DIR/previous" 2>/dev/null || fail "No previous version is recorded on this server."
now="$(current_version)"
docker image inspect "yanmu-app:$prev" >/dev/null 2>&1 || fail "The image of version $prev is no longer on this server. Run: deploy/deploy.sh $prev_sha"

say "Going back from version ${now:-?} to version $prev"
git -c advice.detachedHead=false checkout --quiet --detach "$prev_sha"
export APP_VERSION="$prev"
compose up -d app caddy
if wait_healthy 90; then
  printf '%s %s\n' "$now" "$(cat "$STATE_DIR/current-sha" 2>/dev/null)" > "$STATE_DIR/previous"
  printf '%s\n' "$prev" > "$STATE_DIR/current"
  printf '%s\n' "$prev_sha" > "$STATE_DIR/current-sha"
  record rollback "$prev"
  say "Done: version $prev is running. Tell the developer which version had the problem: $now"
else
  fail "Version $prev did not answer either. See deploy/RUNBOOK.md, incident response."
fi

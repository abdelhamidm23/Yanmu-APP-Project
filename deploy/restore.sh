#!/usr/bin/env bash
# Restores a backup made by deploy/backup.sh.
#
#   deploy/restore.sh --test [latest|<name>]        into a temporary database, to prove the backup works
#                                                    (the quarterly restore test; nothing real is touched)
#   deploy/restore.sh --production <name>           over the live database: ONLY with the developer,
#                                                    after an incident. Asks you to type the backup name.
#
# Names look like yanmu-production-20261201T000000Z.dump.gpg; list them with:
#   rclone lsf "$BACKUP_REMOTE"
source "$(dirname "$0")/lib.sh"
load_env
need gpg
need rclone

mode="${1:-}"
which="${2:-latest}"
case "$mode" in --test | --production) ;; *) sed -n '2,12p' "$0"; exit 1 ;; esac

if [ "$which" = latest ]; then
  which="$(rclone lsf --files-only "$BACKUP_REMOTE" | grep -E "^yanmu-${APP_ENV}-[0-9]{8}T[0-9]{6}Z\.dump\.gpg$" | sort | tail -n 1)"
  [ -n "$which" ] || fail "No backup of ${APP_ENV} found on $BACKUP_REMOTE."
fi
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
say "Fetching $which from $BACKUP_REMOTE"
rclone copyto --quiet "$BACKUP_REMOTE/$which" "$work/backup.gpg"
gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$PASSPHRASE_FILE" --decrypt --output "$work/backup.dump" "$work/backup.gpg"
chmod 600 "$work/backup.dump"

# Row counts of the main records, so a person can compare with the app.
counts_sql="select 'children' as records, count(*) from student union all
  select 'families', count(*) from family union all
  select 'invoices', count(*) from invoice union all
  select 'payments', count(*) from payment union all
  select 'expenses', count(*) from expense union all
  select 'incidents', count(*) from incident union all
  select 'audit entries', count(*) from audit_event"
last_sql="select coalesce(max(at)::text, 'none') from audit_event"

if [ "$mode" = --test ]; then
  name="yanmu-restore-test-$$"
  say "Starting a temporary database ($name)"
  docker run -d --rm --name "$name" -e POSTGRES_PASSWORD=restoretest -e POSTGRES_DB=restore "$PG_IMAGE" >/dev/null
  trap 'docker rm -f "$name" >/dev/null 2>&1; rm -rf "$work"' EXIT
  # A new database container starts once to set itself up (socket only), stops, then starts for real.
  # Only the real start listens on TCP, so wait for that one.
  ready=0
  for _ in $(seq 1 60); do
    if docker exec "$name" pg_isready -h 127.0.0.1 -U postgres -d restore >/dev/null 2>&1; then ready=1; break; fi
    sleep 1
  done
  [ "$ready" = 1 ] || fail "The temporary database did not start."
  pg() { docker exec -i "$name" "$@" -h 127.0.0.1 -U postgres -d restore; }
  say "Restoring $which into it"
  pg psql -q -c "create role yanmu_app login" >/dev/null
  pg pg_restore --no-owner --exit-on-error < "$work/backup.dump"
  say "What the backup contains"
  pg psql -c "$counts_sql"
  echo "Last change recorded in the backup (UTC): $(pg psql -At -c "$last_sql")"
  record restore-test "$which"
  say "Restore test passed: $which opens and its records are readable. Note the figures in the restore-test log (deploy/RESTORE-TEST.md)."
  exit 0
fi

# --production
[ "$which" != latest ] || fail "Name the backup to restore over production; 'latest' is not accepted here."
printf '\nThis REPLACES the live %s database with %s.\nEverything entered after that backup is lost.\n' "$APP_ENV" "$which"
read -r -p "Type the backup name to continue: " typed
[ "$typed" = "$which" ] || fail "Not confirmed. Nothing was changed."
APP_VERSION="$(current_version)"; export APP_VERSION
say "Taking a safety backup of the database as it is now"
"$APP_DIR/deploy/backup.sh"
say "Stopping the app"
compose stop app
say "Restoring $which"
pg_tool pg_restore --clean --if-exists --exit-on-error --single-transaction --dbname="$(owner_url)" < "$work/backup.dump"
pg_tool psql --dbname="$(owner_url)" -c "$counts_sql"
say "Updating the database to this version and starting the app"
compose run --rm -T tools pnpm -s db:setup
compose up -d app
wait_healthy 120 || fail "The app did not answer after the restore. See deploy/RUNBOOK.md, incident response."
record restore-production "$which"
say "Restored $which. Tell everyone to check the last day's entries and enter again what is missing."

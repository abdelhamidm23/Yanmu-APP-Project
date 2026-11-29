#!/usr/bin/env bash
# Backs up the whole database to a second place inside Egypt (spec §14, §15.2).
# Runs every night by itself (the yanmu-backup timer, 02:00 Cairo time) and before every update.
#
#   deploy/backup.sh
#
# 1. Copies the database (pg_dump), encrypted with the passphrase in .backup-passphrase (AES-256).
# 2. Checks the copy can be opened and read back.
# 3. Sends it to BACKUP_REMOTE (Huawei OBS in Cairo, or a second Egyptian server) and checks it arrived.
# 4. Keeps 7 days on this server; on BACKUP_REMOTE keeps every backup of the last
#    BACKUP_KEEP_DAYS (30) days and the first backup of each month for BACKUP_KEEP_MONTHS (12) months.
# 5. Writes the time of the last good backup to $BACKUP_DIR/last-success and, if set, visits
#    BACKUP_HEARTBEAT_URL so a monitor notices when backups stop.
source "$(dirname "$0")/lib.sh"
load_env
need gpg
need rclone
[ -n "${BACKUP_REMOTE:-}" ] || fail "BACKUP_REMOTE is not set in .env: backups must leave this server."
[ -s "$PASSPHRASE_FILE" ] || fail "The backup passphrase file $PASSPHRASE_FILE is missing."

keep_days="${BACKUP_KEEP_DAYS:-30}"
keep_months="${BACKUP_KEEP_MONTHS:-12}"
umask 077
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
name="yanmu-${APP_ENV}-${stamp}.dump.gpg"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
file="$BACKUP_DIR/$name"

say "Backing up the ${APP_ENV} database"
pg_tool pg_dump --format=custom --compress=6 --dbname="$(owner_url)" \
  | gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$PASSPHRASE_FILE" \
        --symmetric --cipher-algo AES256 --output "$file.part"
mv "$file.part" "$file"
chmod 600 "$file"
size="$(stat -c %s "$file")"
[ "$size" -gt 1024 ] || fail "The backup is suspiciously small ($size bytes)."

say "Checking the backup can be read back"
decrypt() { gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$PASSPHRASE_FILE" --decrypt "$file"; }
# The whole file: decryption checks every byte against tampering and damage.
decrypt > /dev/null || fail "The backup could not be decrypted."
# Its table of contents: the database copy itself is readable.
tables="$( (decrypt 2>/dev/null | pg_tool pg_restore --list) 2>/dev/null | grep -c ' TABLE DATA ' || true)"
[ "${tables:-0}" -gt 10 ] || fail "The backup could not be read back (tables found: ${tables:-0})."

say "Sending it to $BACKUP_REMOTE"
rclone copyto --quiet "$file" "$BACKUP_REMOTE/$name"
remote_size="$(rclone size --json "$BACKUP_REMOTE/$name" | sed -n 's/.*"bytes":\([0-9]*\).*/\1/p')"
[ "$remote_size" = "$size" ] || fail "The copy on $BACKUP_REMOTE does not match (local $size, remote ${remote_size:-none})."

# Retention on this server.
find "$BACKUP_DIR" -maxdepth 1 -name 'yanmu-*.dump.gpg' -mtime +7 -delete

# Retention on the remote: names carry the date (yanmu-<env>-YYYYMMDDTHHMMSSZ.dump.gpg).
now_s="$(date -u +%s)"
declare -A first_of_month=()
while IFS= read -r f; do
  [[ "$f" =~ ^yanmu-${APP_ENV}-([0-9]{8})T[0-9]{6}Z\.dump\.gpg$ ]] || continue
  day="${BASH_REMATCH[1]}"
  age_days=$(( (now_s - $(date -u -d "$day" +%s)) / 86400 ))
  month="${day:0:6}"
  if [ "$age_days" -le "$keep_days" ]; then continue; fi
  if [ "$age_days" -le $((keep_months * 31)) ] && [ -z "${first_of_month[$month]:-}" ]; then
    first_of_month[$month]="$f"   # the listing is sorted, so this is the month's earliest backup
    continue
  fi
  rclone deletefile --quiet "$BACKUP_REMOTE/$f"
done < <(rclone lsf --files-only "$BACKUP_REMOTE" | sort)

printf '%s %s %s\n' "$stamp" "$name" "$size" > "$BACKUP_DIR/last-success"
record backup "$name"
if [ -n "${BACKUP_HEARTBEAT_URL:-}" ]; then curl -fsS -m 15 --retry 3 "$BACKUP_HEARTBEAT_URL" >/dev/null || true; fi
say "Backup done: $name ($((size / 1024)) KB), on this server and on $BACKUP_REMOTE"

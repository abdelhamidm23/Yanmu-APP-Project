#!/usr/bin/env bash
# Lists the backups on the second place (BACKUP_REMOTE), newest last, and the last good one.
#
#   deploy/list-backups.sh          the last 20
#   deploy/list-backups.sh all      every one
source "$(dirname "$0")/lib.sh"
load_env
need rclone
[ -n "${BACKUP_REMOTE:-}" ] || fail "BACKUP_REMOTE is not set in .env."
if [ "${1:-}" = all ]; then rclone lsl "$BACKUP_REMOTE" | sort -k2,3; else rclone lsl "$BACKUP_REMOTE" | sort -k2,3 | tail -n 20; fi
echo
echo "Last good backup: $(cat "$BACKUP_DIR/last-success" 2>/dev/null || echo 'none recorded on this server')"

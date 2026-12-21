#!/usr/bin/env bash
# Run under a dedicated scheduler account. Never pass database secrets as arguments.
set -euo pipefail
umask 077
: "${PGSERVICE:?Set PGSERVICE to the read-only PostgreSQL service name}"
: "${BACKUP_RECIPIENT:?Set the public age recipient}"
: "${BACKUP_DRIVE_FOLDER_ID:?Set the private backup folder ID}"
[[ "$BACKUP_RECIPIENT" == age1* && "$BACKUP_DRIVE_FOLDER_ID" =~ ^[a-zA-Z0-9_-]+$ ]] || exit 2
for tool in pg_dump age rclone; do command -v "$tool" >/dev/null; done
file=$(mktemp "${TMPDIR:-/tmp}/aircraft-backup.XXXXXXXX")
trap 'rm -f "$file"' EXIT
name="aircraft-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
remote="aircraftbackup:$name"
export RCLONE_DRIVE_ROOT_FOLDER_ID="$BACKUP_DRIVE_FOLDER_ID"
drive=(rclone --drive-root-folder-id "$BACKUP_DRIVE_FOLDER_ID")
"${drive[@]}" lsf aircraftbackup: --max-depth 1 >/dev/null
pg_dump --no-password --format=custom --no-owner --no-acl | age -r "$BACKUP_RECIPIENT" > "$file"
test -s "$file"
"${drive[@]}" copyto --immutable "$file" "$remote"
"${drive[@]}" cat "$remote" | cmp - "$file"
echo "Verified encrypted upload $name"

#!/usr/bin/env bash
# Run on a trusted scheduler outside GitHub. Only ciphertext goes to GitHub.
set -euo pipefail
umask 077
: "${PGSERVICE:?Configure a read-only PostgreSQL service}"
: "${BACKUP_RECIPIENT:?Set the public age recipient}"
: "${GH_TOKEN:?Provide a token restricted to the backup repository}"
export GH_HOST=github.com GH_PROMPT_DISABLED=1
repo=03Toy05/aircraft-media-backups
for tool in pg_dump age gh; do command -v "$tool" >/dev/null; done
[[ "$BACKUP_RECIPIENT" == age1* ]] || exit 2
private_repo() {
  [[ "$(gh api "repos/$repo" --jq '.visibility')" == private ]] || {
    echo "Cannot confirm private backup destination. Stopping." >&2
    exit 1
  }
}
private_repo
dir=$(mktemp -d)
trap 'rm -f "$dir/aircraft.dump.age"; rmdir "$dir"' EXIT
file="$dir/aircraft.dump.age"
tag="database-$(date -u +%Y%m%dT%H%M%SZ)"
( unset GH_TOKEN; pg_dump --no-password --format=custom --no-owner --no-acl ) |
  age -r "$BACKUP_RECIPIENT" > "$file"
test -s "$file"
private_repo
gh release create "$tag" "$file" --repo "$repo" --draft --title "$tag" --notes "Encrypted Aircraft Media PostgreSQL archive. Original photos excluded."
gh release download "$tag" --repo "$repo" --pattern aircraft.dump.age --output - | cmp - "$file"
private_repo
gh release edit "$tag" --repo "$repo" --draft=false
echo "Verified encrypted upload $tag"

#!/bin/bash
# Fetch new Instagram photos and publish them. launchd runs this on the 1st of each month.
# Works in a temporary checkout of origin/main, so local edits are never touched or published.
set -uo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"

cleanup() {
	git -C "$repo" worktree remove --force "$tmp/site" 2>/dev/null
	rm -rf "$tmp"
}
trap cleanup EXIT

fail() {
	echo "FAILED: $1"
	osascript -e "display notification \"$1\" with title \"Viva Bikes gallery refresh failed\""
	exit 1
}

echo "=== $(date)"

# The network can take a while to come back after the Mac wakes
for _ in {1..20}; do
	curl -sfo /dev/null --max-time 10 https://github.com && break
	sleep 15
done

git -C "$repo" fetch -q origin main || fail "Could not reach GitHub"
git -C "$repo" worktree add -q --detach "$tmp/site" origin/main || fail "Could not create checkout"
cd "$tmp/site" || fail "Could not open checkout"

status=0
NODE_PATH="$repo/../smb-web/site-rebuild/node_modules" node scripts/build-gallery.ts || status=1

git add gallery.html assets/gallery
if git diff --cached --quiet; then
	echo "No gallery changes"
elif [[ "${1:-}" == "--dry-run" ]]; then
	git diff --cached --stat
else
	git commit -qm "Update Instagram gallery" || fail "Could not commit"
	git push -q origin HEAD:main || fail "Could not push to GitHub"
	echo "Published"
fi

[[ $status == 0 ]] || fail "Some photos could not be fetched. See the log."

#!/bin/sh
# Check for git-stash-list: stashes listed with dates and contents.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
git init -q .
git config user.email t@t.com; git config user.name t
printf 'a\n' > a.txt; git add .; git commit -qm "base"
printf 'a\nchange\n' > a.txt; git stash -q -m "my work"
printf 'a\nchange2\n' > a.txt; git stash -q -m "more work"

OUT=$(git stash list --date=short --format='%gd %gs')
echo "$OUT" | grep -q 'my work' || { echo "FAIL: 'my work' missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'more work' || { echo "FAIL: 'more work' missing: $OUT"; exit 1; }
COUNT=$(git stash list | wc -l | tr -d ' ')
[ "$COUNT" = "2" ] || { echo "FAIL: expected 2 stashes, got $COUNT"; exit 1; }
SHOW=$(git stash show stash@{0} --stat 2>/dev/null | grep -c 'a.txt' || true)
[ "$SHOW" -ge 1 ] || { echo "FAIL: stash show should mention a.txt"; exit 1; }
echo "OK"
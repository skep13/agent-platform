#!/bin/sh
# Check for git-file-history: commits touching the file are listed.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
git init -q .
git config user.email t@t.com; git config user.name t
printf 'a\n' > tracked.txt; git add .; git commit -qm "add tracked"
printf 'other\n' > other.txt; git add .; git commit -qm "add other"
printf 'a\nb\n' > tracked.txt; git add .; git commit -qm "update tracked"

OUT=$(git log --oneline -- tracked.txt)
COUNT=$(echo "$OUT" | grep -c .)
[ "$COUNT" = "2" ] || { echo "FAIL: expected 2 commits for tracked.txt, got $COUNT: $OUT"; exit 1; }
echo "$OUT" | grep -q 'update tracked' || { echo "FAIL: 'update tracked' missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'add other' && { echo "FAIL: 'add other' should not touch tracked.txt"; exit 1; }
echo "OK"
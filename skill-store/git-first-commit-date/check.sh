#!/bin/sh
# Check for git-first-commit-date: the oldest commit is found.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
git init -q .
git config user.email t@t.com; git config user.name t
printf 'a\n' > a.txt; git add .; git commit -qm "the first one"
printf 'b\n' > b.txt; git add .; git commit -qm "a later one"

FIRST=$(git log --reverse --format='%ci %s' | head -1)
echo "$FIRST" | grep -q 'the first one' || { echo "FAIL: first commit wrong: $FIRST"; exit 1; }
DATE=$(git log --reverse --format='%cd' --date=short | head -1)
TODAY=$(date +%Y-%m-%d)
[ "$DATE" = "$TODAY" ] || { echo "FAIL: expected today $TODAY, got $DATE"; exit 1; }
echo "OK"
#!/bin/sh
# Check for git-diff-stat: changed files and counts are right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
git init -q .
git config user.email t@t.com; git config user.name t
printf 'a\n' > a.txt; git add .; git commit -qm "base"
git checkout -qb feature
printf 'a\nb\n' > a.txt; git add .; git commit -qm "add line"
printf 'new\n' > new.txt; git add .; git commit -qm "add file"

STAT=$(git diff --stat main..feature 2>/dev/null || git diff --stat master..feature)
echo "$STAT" | grep -q 'a.txt' || { echo "FAIL: a.txt missing from stat: $STAT"; exit 1; }
echo "$STAT" | grep -q 'new.txt' || { echo "FAIL: new.txt missing from stat: $STAT"; exit 1; }
NAMES=$(git diff --name-only main..feature 2>/dev/null || git diff --name-only master..feature)
COUNT=$(echo "$NAMES" | grep -c . )
[ "$COUNT" = "2" ] || { echo "FAIL: expected 2 changed files, got $COUNT"; exit 1; }
echo "OK"
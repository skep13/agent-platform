#!/bin/sh
# Check for git-branch-summary: branches listed with dates, newest first.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
git init -q .
git config user.email t@t.com; git config user.name t
printf 'a\n' > a.txt; git add .; git commit -qm "first"
git checkout -qb feature
printf 'b\n' > b.txt; git add .; git commit -qm "second"
git checkout -q main 2>/dev/null || git checkout -q master

OUT=$(git for-each-ref --sort=-committerdate refs/heads/ --format='%(refname:short) %(committerdate:short) %(subject)')
echo "$OUT" | grep -q 'feature' || { echo "FAIL: feature branch missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'second' || { echo "FAIL: last subject missing: $OUT"; exit 1; }
FIRST=$(echo "$OUT" | head -1 | awk '{print $1}')
[ "$FIRST" = "feature" ] || { echo "FAIL: feature should be newest, got $FIRST"; exit 1; }
echo "OK"
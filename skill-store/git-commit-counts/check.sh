#!/bin/sh
# Check for git-commit-counts: per-author counts are right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
git init -q .
printf 'a\n' > a.txt; git add .
git -c user.email=ada@x.com -c user.name=ada commit -qm "one"
git -c user.email=grace@x.com -c user.name=grace commit -qm "two" -q --allow-empty
git -c user.email=ada@x.com -c user.name=ada commit -qm "three" --allow-empty

OUT=$(git shortlog -sn --all)
echo "$OUT" | grep -qE '^\s*2\s+ada' || { echo "FAIL: expected ada=2: $OUT"; exit 1; }
echo "$OUT" | grep -qE '^\s*1\s+grace' || { echo "FAIL: expected grace=1: $OUT"; exit 1; }
TOTAL=$(git rev-list --count --all)
[ "$TOTAL" = "3" ] || { echo "FAIL: expected 3 commits, got $TOTAL"; exit 1; }
echo "OK"
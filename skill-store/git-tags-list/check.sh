#!/bin/sh
# Check for git-tags-list: tags found with dates, newest first.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
git init -q .
git config user.email t@t.com; git config user.name t
printf 'a\n' > a.txt; git add .
GIT_AUTHOR_DATE="2026-01-01T10:00:00" GIT_COMMITTER_DATE="2026-01-01T10:00:00" git commit -qm "one"
git tag v1.0
printf 'b\n' > b.txt; git add .
GIT_AUTHOR_DATE="2026-06-01T10:00:00" GIT_COMMITTER_DATE="2026-06-01T10:00:00" git commit -qm "two"
git tag -a v2.0 -m "release two"

OUT=$(git for-each-ref --sort=-creatordate --format='%(refname:short) %(creatordate:short)' refs/tags/)
echo "$OUT" | grep -q 'v1.0' || { echo "FAIL: v1.0 missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'v2.0' || { echo "FAIL: v2.0 missing: $OUT"; exit 1; }
FIRST=$(echo "$OUT" | head -1 | awk '{print $1}')
[ "$FIRST" = "v2.0" ] || { echo "FAIL: v2.0 should be newest, got $FIRST"; exit 1; }
echo "OK"
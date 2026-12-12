#!/bin/sh
# Check for git-find-conflict-markers: markers found, clean files not flagged.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
git init -q .
git config user.email t@t.com; git config user.name t
printf 'clean line\n' > clean.txt
printf 'a\n<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> branch\n' > conflicted.txt
git add .; git commit -qm "commit with markers"

OUT=$(git grep -nE '^(<{7}|={7}|>{7})( |$)' || true)
echo "$OUT" | grep -q 'conflicted.txt' || { echo "FAIL: conflicted.txt missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'clean.txt' && { echo "FAIL: clean.txt should not match"; exit 1; }
echo "OK"
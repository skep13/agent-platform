#!/bin/sh
# Check for compare-two-files: added/removed line counts are right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'a\nb\nc\n' > old.txt
printf 'a\nc\nd\n' > new.txt   # b removed, d added

REMOVED=$(diff old.txt new.txt | grep -c '^<' || true)
ADDED=$(diff old.txt new.txt | grep -c '^>' || true)
[ "$REMOVED" = "1" ] || { echo "FAIL: expected 1 removed, got $REMOVED"; exit 1; }
[ "$ADDED" = "1" ] || { echo "FAIL: expected 1 added, got $ADDED"; exit 1; }
echo "OK"
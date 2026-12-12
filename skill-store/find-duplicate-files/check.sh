#!/bin/sh
# Check for find-duplicate-files: two identical files are found, one unique is not.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'same content\n' > a.txt
printf 'same content\n' > b-copy.txt
printf 'different\n' > c.txt

# Step 2: duplicated hashes
DUP=$(find . -type f -exec shasum -a 256 {} + | sort | awk '{print $1}' | uniq -d)
[ -n "$DUP" ] || { echo "FAIL: no duplicate hash found"; exit 1; }

# Step 3: the duplicate hash maps to both files
COUNT=$(find . -type f -exec shasum -a 256 {} + | sort | grep "^$DUP" | wc -l | tr -d ' ')
[ "$COUNT" = "2" ] || { echo "FAIL: expected 2 files with dup hash, got $COUNT"; exit 1; }

echo "OK"
#!/bin/sh
# Check for count-lines-in-folder: runs the skill's commands on sample files.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'a\nb\nc\n' > one.txt
printf 'd\ne\n' > two.txt
printf '# h\n\ntext\n' > three.md

# Step 1: per-file counts, sorted
OUT=$(find . -type f \( -name '*.txt' -o -name '*.md' -o -name '*.csv' -o -name '*.log' \) -exec wc -l {} + | sort -n)
echo "$OUT" | grep -q 'total' || { echo "FAIL: no total line"; exit 1; }
echo "$OUT" | grep -q 'one.txt' || { echo "FAIL: one.txt missing"; exit 1; }

# Step 4: grand total as one number (3 + 2 + 3 = 8)
TOTAL=$(find . -type f -exec cat {} + | wc -l | tr -d ' ')
[ "$TOTAL" = "8" ] || { echo "FAIL: expected total 8, got $TOTAL"; exit 1; }

echo "OK"
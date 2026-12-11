#!/bin/sh
# Check for consistent-tense-check: past and present markers are found separately.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'She walked to the store.\nHe walks every day.\n' > doc.txt

PAST=$(grep -inoE '\b(was|were|had|walked|said|went|made)\b' doc.txt)
PRESENT=$(grep -inoE '\b(is|are|walks|says|goes|makes)\b' doc.txt)
echo "$PAST" | grep -q 'walked' || { echo "FAIL: 'walked' missing from past: $PAST"; exit 1; }
echo "$PRESENT" | grep -q 'walks' || { echo "FAIL: 'walks' missing from present: $PRESENT"; exit 1; }
echo "$PAST" | grep -q '2:' && { echo "FAIL: line 2 should not be past: $PAST"; exit 1; }
echo "$PRESENT" | grep -q '1:' && { echo "FAIL: line 1 should not be present: $PRESENT"; exit 1; }
echo "OK"
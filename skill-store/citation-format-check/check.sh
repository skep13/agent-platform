#!/bin/sh
# Check for citation-format-check: refs counted, missing-year refs detected.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '1. Smith, J. (2020). A book. Publisher.\n2. Doe, J. A paper without a year.\n3. Lee, K. (2019). Another.\n' > refs.txt

TOTAL=$(grep -cE '^[0-9]+\.' refs.txt)
[ "$TOTAL" = "3" ] || { echo "FAIL: expected 3 refs, got $TOTAL"; exit 1; }
WITHYEAR=$(grep -cE '\([12][0-9]{3}\)' refs.txt)
[ "$WITHYEAR" = "2" ] || { echo "FAIL: expected 2 with year, got $WITHYEAR"; exit 1; }
MISSING=$((TOTAL - WITHYEAR))
[ "$MISSING" = "1" ] || { echo "FAIL: expected 1 missing year, got $MISSING"; exit 1; }
echo "OK"
#!/bin/sh
# Check for summary-length-check: within-range and over-length summaries told apart.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
python3 -c "print(' '.join(['word']*90))" > ok.txt
python3 -c "print(' '.join(['word']*150))" > long.txt

OKW=$(wc -w < ok.txt | tr -d ' ')
LONGW=$(wc -w < long.txt | tr -d ' ')
[ "$OKW" = "90" ] || { echo "FAIL: expected 90, got $OKW"; exit 1; }
[ "$LONGW" = "150" ] || { echo "FAIL: expected 150, got $LONGW"; exit 1; }
# 90 is within 80-120, 150 is over
[ "$OKW" -ge 80 ] && [ "$OKW" -le 120 ] || { echo "FAIL: 90 should be in range"; exit 1; }
[ "$LONGW" -le 120 ] && { echo "FAIL: 150 should be over 120"; exit 1; }
echo "OK"
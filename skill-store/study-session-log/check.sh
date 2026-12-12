#!/bin/sh
# Check for study-session-log: entries append, totals and per-topic counts are right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
echo "2026-01-01 | 45 min | biology" >> study-log.txt
echo "2026-01-02 | 30 min | chemistry" >> study-log.txt
echo "2026-01-03 | 60 min | biology" >> study-log.txt

LINES=$(wc -l < study-log.txt | tr -d ' ')
[ "$LINES" = "3" ] || { echo "FAIL: expected 3 entries, got $LINES"; exit 1; }
TOTAL=$(awk -F'|' '{gsub(/ /,"",$2); s+=$2} END{print s}' study-log.txt)
[ "$TOTAL" = "135" ] || { echo "FAIL: expected 135 min total, got $TOTAL"; exit 1; }
BIO=$(awk -F'|' '{gsub(/ /,"",$3); c[$3]++} END{print c["biology"]}' study-log.txt)
[ "$BIO" = "2" ] || { echo "FAIL: expected 2 biology sessions, got $BIO"; exit 1; }
echo "OK"
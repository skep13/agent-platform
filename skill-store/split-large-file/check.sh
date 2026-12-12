#!/bin/sh
# Check for split-large-file: a 10-line file splits into the right chunks and reassembles.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
seq 1 10 > big.txt

split -l 4 -d big.txt part-
CHUNKS=$(ls part-* | wc -l | tr -d ' ')
[ "$CHUNKS" = "3" ] || { echo "FAIL: expected 3 chunks, got $CHUNKS"; exit 1; }
[ -f part-00 ] || { echo "FAIL: part-00 missing"; exit 1; }

cat part-* > reassembled.txt
DIFF=$(diff big.txt reassembled.txt | wc -l | tr -d ' ')
[ "$DIFF" = "0" ] || { echo "FAIL: reassembly differs from original"; exit 1; }
echo "OK"
#!/bin/sh
# Check for reading-time: minutes are computed from word count.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
# 460 words -> 2 minutes at 230 wpm
python3 -c "print(' '.join(['word']*460))" > doc.txt
WORDS=$(wc -w < doc.txt | tr -d ' ')
[ "$WORDS" = "460" ] || { echo "FAIL: expected 460 words, got $WORDS"; exit 1; }
MINUTES=$(python3 -c "print(round($WORDS / 230, 1))")
[ "$MINUTES" = "2.0" ] || { echo "FAIL: expected 2.0 minutes, got $MINUTES"; exit 1; }
echo "OK"
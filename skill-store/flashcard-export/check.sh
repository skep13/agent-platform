#!/bin/sh
# Check for flashcard-export: TSV becomes a clean CSV, tab-less rows skipped.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'mitochondria\tthe powerhouse of the cell\nphotosynthesis\tplants make food from light\nno-tab-line\n' > cards.tsv
python3 -c "import csv,sys
rows=[l.rstrip('\n').split('\t',1) for l in open(sys.argv[1]) if '\t' in l]
w=csv.writer(open(sys.argv[2],'w',newline=''))
w.writerows(rows)" cards.tsv cards.csv

LINES=$(wc -l < cards.csv | tr -d ' ')
[ "$LINES" = "2" ] || { echo "FAIL: expected 2 cards, got $LINES"; exit 1; }
grep -q 'mitochondria,the powerhouse of the cell' cards.csv || { echo "FAIL: card 1 wrong: $(cat cards.csv)"; exit 1; }
grep -q 'no-tab-line' cards.csv && { echo "FAIL: tab-less line should be skipped"; exit 1; }
echo "OK"
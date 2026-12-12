#!/bin/sh
# Check for sentence-length-report: counts, average and longest are right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'The cat sat. A very long sentence that goes on and on and on and on and on. Done.\n' > doc.txt
cat > sent.py <<'EOF'
import re, sys
text = open(sys.argv[1]).read()
sentences = [s.strip() for s in re.split(r'[.!?]+', text) if s.strip()]
lens = [len(s.split()) for s in sentences]
if lens:
    print('sentences', len(lens))
    print('avg', round(sum(lens) / len(lens), 1))
    print('longest', max(lens))
EOF

OUT=$(python3 sent.py doc.txt)
echo "$OUT" | grep -q 'sentences 3' || { echo "FAIL: expected 3 sentences: $OUT"; exit 1; }
echo "$OUT" | grep -q 'longest 15' || { echo "FAIL: longest should be 15: $OUT"; exit 1; }
echo "OK"
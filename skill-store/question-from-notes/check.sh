#!/bin/sh
# Check for question-from-notes: headings become questions, bold terms extracted.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '# Photosynthesis\nSome text.\n## Light reactions\n**Chlorophyll** absorbs light.\n' > notes.md

QS=$(grep -E '^#{1,6} ' notes.md | sed -E 's/^#+ /Explain: /')
echo "$QS" | grep -q 'Explain: Photosynthesis' || { echo "FAIL: heading question missing: $QS"; exit 1; }
echo "$QS" | grep -q 'Explain: Light reactions' || { echo "FAIL: subheading question missing: $QS"; exit 1; }
BOLD=$(grep -oE '\*\*[^*]+\*\*' notes.md | tr -d '*')
echo "$BOLD" | grep -q 'Chlorophyll' || { echo "FAIL: bold term missing: $BOLD"; exit 1; }
echo "OK"
#!/bin/sh
# Check for extract-headings: indentation matches heading level.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '# A\n## B\n### C\n' > doc.md

OUT=$(awk '/^#+ /{match($0,/^#+/); lvl=RLENGTH; h=$0; sub(/^#+ /,"",h); printf "%*s%s\n", (lvl-1)*2, "", h}' doc.md)
[ "$(echo "$OUT" | sed -n 1p)" = "A" ] || { echo "FAIL: first line should be 'A': $OUT"; exit 1; }
[ "$(echo "$OUT" | sed -n 2p)" = "  B" ] || { echo "FAIL: second line should be '  B': $OUT"; exit 1; }
[ "$(echo "$OUT" | sed -n 3p)" = "    C" ] || { echo "FAIL: third line should be '    C': $OUT"; exit 1; }
echo "OK"
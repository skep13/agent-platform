#!/bin/sh
# Check for acronym-expand-first-use: acronyms listed, defined ones detected.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf 'We use the Hypertext Transfer Protocol (HTTP) a lot.\nThe API is defined in that style.\n' > doc.txt

ACRONYMS=$(grep -oE '\b[A-Z]{2,}\b' doc.txt | sort | uniq -c | sort -rn)
echo "$ACRONYMS" | grep -q 'HTTP' || { echo "FAIL: HTTP missing: $ACRONYMS"; exit 1; }
DEFINED=$(grep -nE '\([A-Z]{2,}\)' doc.txt)
echo "$DEFINED" | grep -q '(HTTP)' || { echo "FAIL: (HTTP) definition missing: $DEFINED"; exit 1; }
echo "OK"
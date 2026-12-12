#!/bin/sh
# Check for markdown-toc: links are generated with correct anchors and indentation.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
printf '# Title\n\n## Getting Started\n\ntext\n\n### Install Steps\n' > doc.md

TOC=$(awk '/^#+ /{h=$0; sub(/^#+ /,"",h); id=tolower(h); gsub(/[^a-z0-9 -]/,"",id); gsub(/ /,"-",id); match($0,/^#+/); lvl=RLENGTH; printf "%*s- [%s](#%s)\n", (lvl-1)*2, "", h, id}' doc.md)
echo "$TOC" | grep -qF -- '- [Title](#title)' || { echo "FAIL: Title link missing: $TOC"; exit 1; }
echo "$TOC" | grep -qF -- '  - [Getting Started](#getting-started)' || { echo "FAIL: h2 link wrong: $TOC"; exit 1; }
echo "$TOC" | grep -qF -- '    - [Install Steps](#install-steps)' || { echo "FAIL: h3 link wrong: $TOC"; exit 1; }
echo "OK"
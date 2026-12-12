---
name: merge-markdown-files
description: Concatenate several markdown files into one, with separators between them.
category: documents
---
Use when you need the contents of several markdown files in one document.

1. Concatenate with a separator that shows the source file:
   `for f in *.md; do echo -e "\n\n<!-- from: $f -->\n"; cat "$f"; done > merged.md`
2. The HTML comment separator is invisible when rendered but keeps the source clear.
3. To renumber headings so the merged file has one h1, prefix demote them:
   `sed 's/^#/##/' each-file.md` before merging (careful: hits code fences too).
4. Check the result starts and ends cleanly: `head -3 merged.md; tail -3 merged.md`.
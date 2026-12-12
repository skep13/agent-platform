---
name: strip-markdown
description: Reduce a markdown file to plain text — no markers, no links syntax.
category: documents
---
Use when you need the words of a markdown document without the formatting.

1. Remove common markers:
   `sed -E 's/^#+ //; s/\*\*//g; s/\*//g; s/`//g' doc.md`
2. Turn links into just their text: `sed -E 's/\[([^]]+)\]\([^)]+\)/\1/g' doc.md`.
3. Drop image syntax entirely: `sed -E 's/!\[[^]]*\]\([^)]*\)//g' doc.md`.
4. Remove code fence lines: `sed -E '/^```/d' doc.md`.
5. Chain them: `sed -E 's/\[([^]]+)\]\([^)]+\)/\1/g; s/^#+ //; s/\*\*//g; s/`//g' doc.md`.
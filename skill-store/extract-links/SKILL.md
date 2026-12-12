---
name: extract-links
description: List every URL in a markdown or text file, one per line, deduplicated.
category: documents
---
Use when you want all the links out of a document, e.g. to check or share them.

1. Markdown links and bare URLs:
   `grep -oE '(https?://[^ )>"]+|]\([^)]+\))' doc.md | sed 's/^](//; s/)$//' | sort -u`
2. Simpler, any http(s) run up to a space, quote or angle bracket:
   `grep -oE 'https?://[^ ">)]+' doc.md | sort -u`
3. To keep duplicates and order: drop the `sort -u`.
4. To count links: `grep -oE 'https?://[^ ">)]+' doc.md | wc -l`.
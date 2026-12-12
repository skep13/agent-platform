---
name: markdown-word-count
description: Count words and characters per heading section in a markdown file.
category: documents
---
Use when you want to know how long each section of a markdown document is.

1. Split the file at headings and count words per section:
   `awk '/^#/{if(sec)print sec": "n; sec=$0; n=0; next}{n+=NF}END{if(sec)print sec": "n}' doc.md`
2. That prints each heading with the word count that follows it.
3. For a whole-file count: `wc -w doc.md`.
4. Sections before the first heading are skipped by the awk above; count them with
   `sed -n '1,/^#/p' doc.md | wc -w` if you need them.
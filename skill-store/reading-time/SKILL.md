---
name: reading-time
description: Estimate how long a document takes to read, from its word count.
category: writing
---
Use when you want to say "this is a 5-minute read".

1. Count words: `wc -w <file>`.
2. Divide by a reading speed. Average silent reading is ~200-250 words per minute; use 230.
3. Minutes: `echo $(( $(wc -w < file) / 230 ))` (integer minutes) or use python for a decimal:
   `python3 -c "print(round($(wc -w < file | tr -d ' ') / 230, 1))"`.
4. For a folder, sum the words first: `cat <folder>/*.md | wc -w`.
5. Speaking pace is slower (~150 wpm); use that for spoken content.
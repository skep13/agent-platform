---
name: split-large-file
description: Cut a large file into smaller chunks of N lines each.
category: files
---
Use when a file is too big to open or process at once and you need it in pieces.

1. Split into chunks of 1000 lines, prefixed part-:
   `split -l 1000 big.txt part-`
2. This creates part-aa, part-ab, part-ac, ... Add a suffix pattern with
   `split -l 1000 -d big.txt part-` for numeric suffixes (part-01, part-02, ...).
3. Reassemble in order: `cat part-* > big.txt` (works because split keeps order).
4. Check the chunk count: `ls part-* | wc -l`.
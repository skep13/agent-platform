---
name: compare-two-files
description: Summarise how two text files differ — added, removed and changed lines.
category: files
---
Use when you have two versions of a file and want a quick picture of the differences.

1. Unified diff with context: `diff -u old.txt new.txt`.
2. Count the changes:
   `diff old.txt new.txt | grep -c '^<'` (lines only in old)
   `diff old.txt new.txt | grep -c '^>'` (lines only in new)
3. Just the line numbers that differ: `diff --unchanged-line-format= --old-line-format='OLD %dn: %L' --new-line-format='NEW %dn: %L' old.txt new.txt`.
4. For a side-by-side view: `diff -y old.txt new.txt`.
5. `diff -q` says only whether they differ at all.
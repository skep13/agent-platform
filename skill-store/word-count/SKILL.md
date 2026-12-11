---
name: word-count
description: Count words in a file or folder, with a per-file breakdown.
category: writing
---
Use when you need to know how long something is, in words.

1. Words in one file: `wc -w <file>`.
2. Words across a folder: `wc -w <folder>/*.md` (prints each file plus a total).
3. Total only, no per-file lines: `cat <folder>/*.md | wc -w`.
4. Words excluding a pattern (e.g. code blocks): strip first, then count.
5. `wc -w` counts whitespace-separated tokens; punctuation attached to a word counts as part of it.
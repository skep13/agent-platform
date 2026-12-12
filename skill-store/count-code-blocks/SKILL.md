---
name: count-code-blocks
description: Count fenced code blocks in a markdown file, per language.
category: documents
---
Use when you want to know how much code a markdown document holds, and in what languages.

1. Count blocks per language tag:
   `grep -E '^```[a-zA-Z]' doc.md | sed 's/^```//' | sort | uniq -c | sort -rn`
2. Total blocks (open or close fence): `grep -c '^```' doc.md`, then halve it
   if every block is properly closed: `echo $(( $(grep -c '^```' doc.md) / 2 ))`.
3. To list the languages only: `grep -E '^```[a-zA-Z]' doc.md | sed 's/^```//' | sort -u`.
4. Untagged blocks (``` with no language) are missed by step 1; count them with
   `grep -c '^```$' doc.md` (approximate, since closing fences also match).
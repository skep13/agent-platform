---
name: citation-format-check
description: Check that references in a bibliography follow one consistent format.
category: study
---
Use when a reference list mixes styles and you want it consistent.

1. List the references: `grep -nE '^[0-9]+\.|^- ' <file>` (numbered or bulleted).
2. Check for a year in parentheses or after the authors: `grep -cE '\([12][0-9]{3}\)' <file>`.
3. APA-ish: Author (Year). Title. Check with `grep -E '[A-Z][a-z]+, [A-Z]\.' <file>`.
4. Count references missing a year: compare total refs to refs with a year.
5. Pick one style (APA, MLA, Chicago) and fix the rest to match. Do not mix.
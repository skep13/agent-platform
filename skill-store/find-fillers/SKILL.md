---
name: find-fillers
description: Flag filler words and hedge phrases that weaken writing.
category: writing
---
Use when you want to cut wordiness from a draft.

1. Grep for common fillers and hedges:
   `grep -inoE '\b(very|really|just|actually|basically|literally|quite|rather|somewhat|kind of|sort of|in order to|that is to say)\b' <file>`
2. `-o` prints each match with its line number; review in context.
3. "in order to" is almost always just "to"; "very" is usually removable.
4. Count them: append `| wc -l`.
5. Not every hit is bad — read each before cutting. The point is awareness, not removal.
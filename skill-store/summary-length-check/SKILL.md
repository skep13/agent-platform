---
name: summary-length-check
description: Check a summary is within a target length (words or sentences).
category: study
---
Use when you must keep a summary to a set length, e.g. "100 words max".

1. Count words: `wc -w < summary.txt`.
2. Count sentences: `grep -oE '[.!?]' < summary.txt | wc -l` (approximate).
3. Compare to the target: `WORDS=$(wc -w < s.txt); [ "$WORDS" -le 100 ] && echo ok || echo "too long: $WORDS"`.
4. For a range (e.g. 80-120 words), check both bounds.
5. Trim by cutting examples and adjectives before cutting key facts.
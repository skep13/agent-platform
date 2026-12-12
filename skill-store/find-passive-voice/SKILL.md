---
name: find-passive-voice
description: Flag likely passive-voice constructions in a text file.
category: writing
---
Use when you want to tighten prose by finding passive voice.

1. Passive voice is "be + past participle", often with "by". Flag the common forms:
   `grep -inoE '\b(is|are|was|were|be|been|being)\s+[a-z]+(ed|en)\b' <file>`
2. `-o` prints just the match, `-i` case-insensitive, `-n` line numbers.
3. This is a heuristic: it catches "was eaten", "is broken", but also some actives ("is gone").
4. Review each hit; rewrite passive to active where it reads stronger.
5. Count them: append `| wc -l` to see how much passive voice is present.
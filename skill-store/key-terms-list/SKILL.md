---
name: key-terms-list
description: List the most frequent non-stopword terms in a document (a keyword list).
category: study
---
Use when you want to know what a document is mostly about, by its frequent words.

1. Lowercase, split into words, drop short words and common stop words, count:
   `tr 'A-Z' 'a-z' < file | tr -c 'a-z' '\n' | grep -vE '^(the|a|an|and|or|of|to|in|is|it|that|for|on|with|as|at|be|this|by|from)$' | sort | uniq -c | sort -rn | head -20`
2. `tr -c 'a-z' '\n'` turns every non-letter into a newline, splitting words.
3. The stop-word list removes grammar words; extend it for your document.
4. The top 20 counts are your keyword candidates.
5. Review: some high-frequency words may still be generic; drop them by hand.
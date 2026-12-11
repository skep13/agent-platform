---
name: question-from-notes
description: Turn each heading or bold term in notes into a practice question.
category: study
---
Use when you want to self-test from your own notes.

1. From headings: `grep -E '^#{1,6} ' <file> | sed -E 's/^#+ //'` gives the topics.
2. Turn each into a question: prefix "What is " or "Explain ":
   `grep -E '^#{1,6} ' notes.md | sed -E 's/^#+ /Explain: /'`
3. From bold terms: `grep -oE '\*\*[^*]+\*\*' <file> | tr -d '*'` then wrap each as a question.
4. Write the questions to a file: append `> questions.txt`.
5. Answer them from memory, then check against the notes. Do not just re-read.
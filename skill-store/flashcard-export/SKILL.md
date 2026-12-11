---
name: flashcard-export
description: Turn a two-column TSV (term, definition) into a CSV importable by quiz apps.
category: study
---
Use when you have notes as "term<TAB>definition" and want flashcards.

1. Convert TSV to CSV with python (handles quotes and commas in definitions):
   `python3 -c "import csv,sys
rows=[l.rstrip('\n').split('\t',1) for l in open(sys.argv[1]) if '\t' in l]
w=csv.writer(open(sys.argv[2],'w',newline=''))
w.writerows(rows)" cards.tsv cards.csv`
2. Rows without a tab are skipped; clean your source first.
3. Most quiz apps (Anki, Quizlet) import CSV with question,answer columns.
4. Check the count: `wc -l cards.csv` should match your term count.
5. Escape any stray quotes by letting csv.writer do it (as above), not by hand.
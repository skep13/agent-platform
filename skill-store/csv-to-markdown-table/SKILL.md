---
name: csv-to-markdown-table
description: Turn a CSV file into a markdown table you can paste into a document.
category: documents
---
Use when you have a small CSV and want it as a table in markdown.

1. Convert, assuming the first row is the header:
   `awk -F, 'NR==1{printf "| %s |\n|", $0; for(i=2;i<=NF;i++)printf "---|"; print ""; next}{printf "| %s |\n", $0}' data.csv`
   (Simpler: pipe each line through a formatter below.)
2. Clean one-liner: `awk -F, '{for(i=1;i<=NF;i++)printf "%s | ",$0; print ""}' data.csv`
   then wrap the first two rows as header and separator by hand.
3. For real work use python: `python3 -c "import csv,sys; [print('| '+' | '.join(r)+' |') for r in csv.reader(open('data.csv'))]"`.
4. Keep cell text free of raw `|` or escape it as `\|` first.
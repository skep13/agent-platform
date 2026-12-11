---
name: csv-column-extract
description: Pull one column out of a CSV, unique and sorted.
category: data
---
Use when you need the distinct values of one column, e.g. all the cities in a table.

1. With a real parser (handles quotes):
   `python3 -c "import csv,sys; i=list(csv.reader(open('data.csv')))[0].index('city'); vals=sorted({r[i] for r in list(csv.reader(open('data.csv')))[1:] if len(r)>i}); print('\n'.join(vals))"`
2. Simpler when no quoted commas: `cut -d, -f3 data.csv | tail -n +2 | sort -u`.
3. `cut -f` is column number, not name; find the number from the header first.
4. To count distinct values instead of listing: `... | sort -u | wc -l`.
5. To keep duplicates: drop the `-u` / the set comprehension.
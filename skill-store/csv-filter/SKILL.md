---
name: csv-filter
description: Keep only the rows of a CSV that match a condition.
category: data
---
Use when you want a subset of a CSV, e.g. only rows where a column is above a value.

1. With python (numeric or string condition):
   `python3 -c "import csv,sys
rows=list(csv.DictReader(open('data.csv')))
out=[r for r in rows if float(r['age'])>40]
w=csv.DictWriter(sys.stdout,fieldnames=rows[0].keys()); w.writeheader(); w.writerows(out)"`
2. String equality: `if r['city']=='london'`.
3. Multiple conditions: combine with `and` / `or` in the comprehension.
4. To drop rows instead of keep, use `if not (...)`.
5. Keep the header: write `fieldnames` before the rows, as above.
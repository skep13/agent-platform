---
name: csv-stats
description: Report rows, columns and basic stats for a CSV file.
category: data
---
Use when you get a CSV and want a quick picture of its shape and contents.

1. Rows and columns:
   `python3 -c "import csv; r=list(csv.reader(open('data.csv'))); print('rows', len(r)-1); print('cols', len(r[0]))"`
2. Column names: `head -1 data.csv`.
3. For numeric columns, min/max/mean with python's csv + statistics (see data-profile skill).
4. Watch for a trailing newline creating an empty last row; filter rows where all cells are empty.
5. If the CSV has quoted fields with commas, always use a real parser (python csv), not cut/awk.
---
name: merge-csv-files
description: Stack several CSV files that share a header into one, dropping duplicate rows.
category: files
---
Use when you have several CSVs with the same columns and want them combined once.

1. Keep the header from the first file, then the data rows of all files:
   `head -1 first.csv > merged.csv`
   `for f in *.csv; do tail -n +2 "$f"; done >> merged.csv`
2. Drop duplicate rows, keeping the header:
   `{ head -1 merged.csv; tail -n +2 merged.csv | sort -u; } > tmp && mv tmp merged.csv`
3. If the files have different column orders, align them first — do not merge blindly.
4. Check the result: `wc -l merged.csv` should equal 1 header plus the unique data rows.
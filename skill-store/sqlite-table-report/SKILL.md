---
name: sqlite-table-report
description: Report the tables, schemas and row counts of a SQLite file.
category: data
---
Use when you open an unknown .db file and want to know what is inside.

1. List tables: `sqlite3 data.db ".tables"`.
2. Schema of one table: `sqlite3 data.db ".schema people"`.
3. Row counts for every table:
   `for t in $(sqlite3 data.db ".tables"); do echo "$t: $(sqlite3 data.db "SELECT count(*) FROM $t;")"; done`
4. Full schema dump: `sqlite3 data.db .dump` (large; redirect to a file).
5. File size and page count: `sqlite3 data.db "PRAGMA page_count; PRAGMA page_size;"`.
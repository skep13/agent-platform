---
name: sqlite-query-file
description: Run a SQL query against a .sqlite or .db file and print the rows.
category: data
---
Use when you have a SQLite database file and want to pull data out of it.

1. Run a query: `sqlite3 data.db "SELECT name, age FROM people LIMIT 10;"`.
2. With column headers: `sqlite3 -header -column data.db "SELECT * FROM people;"`.
3. CSV out: `sqlite3 -csv -header data.db "SELECT * FROM people;" > people.csv`.
4. List tables first: `sqlite3 data.db ".tables"`.
5. Read-only is safer: open with `sqlite3 "file:data.db?mode=ro" "SELECT ..."`.
6. The file is a single binary file; copy it before any write query.
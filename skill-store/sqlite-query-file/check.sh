#!/bin/sh
# Check for sqlite-query-file: a query returns the right rows.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
python3 -c "import sqlite3; c=sqlite3.connect('data.db'); c.execute('CREATE TABLE people(name TEXT, age INT)'); c.executemany('INSERT INTO people VALUES (?,?)',[('ada',36),('grace',45)]); c.commit()"

OUT=$(sqlite3 -csv -header data.db "SELECT name, age FROM people ORDER BY age;")
echo "$OUT" | head -1 | grep -q 'name,age' || { echo "FAIL: header wrong: $OUT"; exit 1; }
echo "$OUT" | grep -q 'ada,36' || { echo "FAIL: ada row missing: $OUT"; exit 1; }
echo "$OUT" | grep -q 'grace,45' || { echo "FAIL: grace row missing: $OUT"; exit 1; }
# Read-only open works
sqlite3 "file:data.db?mode=ro" "SELECT count(*) FROM people;" | grep -q '^2$' || { echo "FAIL: ro open failed"; exit 1; }
echo "OK"
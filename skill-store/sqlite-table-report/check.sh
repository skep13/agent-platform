#!/bin/sh
# Check for sqlite-table-report: tables, schemas and row counts are right.
set -e
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
python3 -c "import sqlite3; c=sqlite3.connect('data.db'); c.execute('CREATE TABLE a(x TEXT)'); c.execute('CREATE TABLE b(y INT)'); c.executemany('INSERT INTO a VALUES (?)',[('1',),('2',),('3',)]); c.executemany('INSERT INTO b VALUES (?)',[(9,),]); c.commit()"

TABLES=$(sqlite3 data.db ".tables" | tr -s ' ' '\n' | grep -v '^$' | sort | tr '\n' ' ')
[ "$TABLES" = "a b " ] || { echo "FAIL: expected tables 'a b', got '$TABLES'"; exit 1; }
SCHEMA=$(sqlite3 data.db ".schema a")
echo "$SCHEMA" | grep -q 'CREATE TABLE a' || { echo "FAIL: schema wrong: $SCHEMA"; exit 1; }
COUNTS=$(for t in $(sqlite3 data.db ".tables"); do echo "$t:$(sqlite3 data.db "SELECT count(*) FROM $t;")"; done | sort | tr '\n' ' ')
[ "$COUNTS" = "a:3 b:1 " ] || { echo "FAIL: expected 'a:3 b:1', got '$COUNTS'"; exit 1; }
echo "OK"
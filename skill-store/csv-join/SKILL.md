---
name: csv-join
description: Join two CSV files on a shared column, like a SQL join.
category: data
---
Use when you have two CSVs and want to combine rows that share a key column.

1. Write join.py:
   `import csv,sys
left=list(csv.DictReader(open(sys.argv[1])))
key=sys.argv[3]
right={r[key]:r for r in csv.DictReader(open(sys.argv[2]))}
rfields=list(next(iter(right.values())).keys()) if right else []
w=csv.DictWriter(sys.stdout,fieldnames=list(left[0].keys())+[k for k in rfields if k!=key],lineterminator='\n')
w.writeheader()
for l in left:
    r=right.get(l[key],{})
    w.writerow({**l,**{k:v for k,v in r.items() if k!=key}})`
2. Run: `python3 join.py people.csv cities.csv id city > joined.csv`.
   Args: left.csv right.csv <key-column> <column-to-bring-in>.
3. This is a left join: every left row is kept; missing matches get empty cells.
4. Columns with the same name: the right one is skipped to avoid clashes (rename first if you need both).
5. For an inner join, only write rows where `r` is non-empty.
---
name: data-profile
description: Profile a CSV — per-column type, count, and numeric min/max/mean.
category: data
---
Use when you get an unknown CSV and want to understand each column.

1. Write profile.py:
   `import csv,sys
rows=list(csv.DictReader(open(sys.argv[1])))
for col in rows[0].keys():
    vals=[r[col] for r in rows]
    nums=[]
    for v in vals:
        try: nums.append(float(v))
        except: pass
    if nums and len(nums)==len(vals):
        print(f'{col}: numeric n={len(nums)} min={min(nums)} max={max(nums)} mean={sum(nums)/len(nums):.2f}')
    else:
        uniq=len(set(vals))
        print(f'{col}: text n={len(vals)} unique={uniq} sample={vals[0]!r}')`
2. Run: `python3 profile.py data.csv`.
3. A column is called numeric only if every value parses as a number.
4. For text columns it reports how many distinct values and one sample.
5. Extend with `statistics.median` or a histogram if you need more.
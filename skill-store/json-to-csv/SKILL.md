---
name: json-to-csv
description: Convert a JSON array of flat objects into a CSV file.
category: data
---
Use when you have a JSON array and need a spreadsheet-friendly CSV.

1. Convert with python (ordered key union, so columns keep first-seen order):
   `python3 -c "import json,csv
d=json.load(open('data.json'))
keys=[]
for row in d:
    for k in row:
        if k not in keys: keys.append(k)
w=csv.DictWriter(open('out.csv','w',newline=''),fieldnames=keys,lineterminator='\n')
w.writeheader(); w.writerows(d)"`
2. The header is the union of keys across all objects, in first-seen order,
   so missing fields become empty cells. A plain set would scramble the order.
3. Nested values are written as their repr; flatten first (see json-flatten) if you want clean columns.
4. `newline=''` on open is required on some platforms to avoid blank lines.
5. Check: `head -3 out.csv` and `wc -l out.csv` (rows + 1 header).
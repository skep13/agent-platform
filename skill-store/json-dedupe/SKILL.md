---
name: json-dedupe
description: Remove duplicate elements from a JSON array, keeping the first of each.
category: data
---
Use when a JSON array has repeated objects and you want each key value once.

1. Dedupe by a key with python:
   `python3 -c "import json; d=json.load(open('data.json')); seen=set(); out=[]
for x in d:
    k=x['id']
    if k not in seen: seen.add(k); out.append(x)
json.dump(out,open('deduped.json','w'),indent=2)"`
2. That keeps the first object for each `id`; later duplicates are dropped.
3. To dedupe on the whole object (no key), use a tuple of sorted items as the key,
   or `json.dumps(x, sort_keys=True)`.
4. Order is preserved (first occurrence wins). `set` alone would lose order.
5. Check the count: `python3 -c "import json; print(len(json.load(open('deduped.json'))))"`.
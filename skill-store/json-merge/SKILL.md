---
name: json-merge
description: Deep-merge several JSON files into one, later files winning on conflicts.
category: data
---
Use when you have config split across JSON files and want them combined.

1. Deep-merge with python (write merge.py):
   `import json,sys
def merge(a,b):
    out=dict(a)
    for k,v in b.items():
        out[k]=merge(out[k],v) if isinstance(out.get(k),dict) and isinstance(v,dict) else v
    return out
result={}
for f in sys.argv[1:]: result=merge(result,json.load(open(f)))
print(json.dumps(result,indent=2))`
2. Run: `python3 merge.py base.json override.json > merged.json`.
3. Later files override earlier ones; nested dicts merge, other values replace.
4. Arrays replace whole, they do not concatenate — merge them by hand if you need that.
5. Check the result parses: `python3 -m json.tool merged.json > /dev/null`.
---
name: json-flatten
description: Flatten nested JSON into dotted key paths, one leaf per line.
category: data
---
Use when you have nested JSON and want a flat list of every value with its path.

1. Flatten with python:
   `python3 -c "import json; d=json.load(open('data.json'));
def flat(o,p=''):
  ..."` — easier as a file. Write this to flatten.py:
   `import json,sys
def flat(o,p=''):
    if isinstance(o,dict):
        for k,v in o.items(): yield from flat(v,f'{p}.{k}' if p else k)
    elif isinstance(o,list):
        for i,v in enumerate(o): yield from flat(v,f'{p}[{i}]')
    else: yield p,o
for k,v in flat(json.load(open(sys.argv[1]))): print(f'{k} = {v}')" data.json`
2. Output is `path = value`, one per line.
3. Arrays become `path[0]`, `path[1]`, ...
4. Empty objects and arrays produce no lines; handle them if you need a placeholder.
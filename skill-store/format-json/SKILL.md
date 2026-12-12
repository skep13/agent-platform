---
name: format-json
description: Pretty-print JSON files in place, with a backup of the original.
category: code
---
Use when JSON files are minified or badly indented and you want them readable.

1. Back up, then reformat one file:
   `cp file.json file.json.bak && python3 -m json.tool file.json > tmp.json && mv tmp.json file.json`
2. `python3 -m json.tool` uses 4-space indent; for 2-space use
   `python3 -c "import json,sys; print(json.dumps(json.load(open(sys.argv[1])), indent=2))" file.json`.
3. Many files: loop the step 1 command over `find . -name '*.json' -not -path '*/node_modules/*'`.
4. If json.tool fails, the file was invalid — restore the .bak and fix by hand.
5. Remove .bak files once you are happy: `find . -name '*.json.bak' -delete`.
---
name: list-script-commands
description: List the npm scripts of a package.json with what each one does.
category: code
---
Use when you inherit a project and want to know what commands it offers.

1. List script names: `jq -r '.scripts | keys[]' package.json`.
2. With the command each runs: `jq -r '.scripts | to_entries[] | "\(.key): \(.value)"' package.json`.
3. If jq is missing: `python3 -c "import json; [print(k+': '+v) for k,v in json.load(open('package.json'))['scripts'].items()]"`.
4. Look for the important ones first: build, test, check, dev, start, lint.
5. Cross-check with README if the scripts are unclear.
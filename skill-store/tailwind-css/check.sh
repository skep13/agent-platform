#!/bin/sh
# Check for tailwind-css: the command in SKILL.md finds the version, installed or only asked for.
set -e
SKILL="${SKILL_DIR:-$(dirname "$0")}/SKILL.md"
CMD=$(grep -m1 "^grep -m1 '\"version\"'" "$SKILL")
[ -n "$CMD" ] || { echo "FAIL: no version command in SKILL.md"; exit 1; }
printf '{\n  "devDependencies": { "tailwindcss": "^3.4.0" }\n}\n' > package.json
sh -c "$CMD" 2>/dev/null | grep -q '\^3\.4\.0' || { echo "FAIL: missed the version in package.json"; exit 1; }
mkdir -p node_modules/tailwindcss
printf '{\n  "name": "tailwindcss",\n  "version": "4.3.5"\n}\n' > node_modules/tailwindcss/package.json
sh -c "$CMD" | grep -q '4\.3\.5' || { echo "FAIL: missed the installed version"; exit 1; }
echo "OK"

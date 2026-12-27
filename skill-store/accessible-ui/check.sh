#!/bin/sh
# Check for accessible-ui: the contrast script in SKILL.md gives the known answers.
set -e
SKILL="${SKILL_DIR:-$(dirname "$0")}/SKILL.md"
sed -n "/^python3 - /,/^PY\$/p" "$SKILL" | sed '1d;$d' > contrast.py
[ -s contrast.py ] || { echo "FAIL: no script found in SKILL.md"; exit 1; }
want() {
  GOT=$(python3 contrast.py "$1" "$2")
  case "$GOT" in "$3"*"$4") ;; *) echo "FAIL: $1 on $2 gave: $GOT"; exit 1 ;; esac
}
want '#000' '#ffffff' '21.00' 'fine for all text'
want '#ffffff' '#6b7280' '4.83' 'fine for all text'
want '#9ca3af' '#ffffff' '2.54' 'too low'
want '#888888' '#ffffff' '3.54' 'large text and icons only'
echo "OK"

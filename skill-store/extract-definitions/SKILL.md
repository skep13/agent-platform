---
name: extract-definitions
description: Pull "term: definition" or "term - definition" lines out of notes.
category: study
---
Use when your notes define terms inline and you want them as a list.

1. Grep for colon definitions: `grep -nE '^[A-Z][A-Za-z -]+: ' <file>`.
2. Grep for dash definitions: `grep -nE '^[A-Z][A-Za-z -]+ - ' <file>`.
3. Both: `grep -nE '^[A-Z][A-Za-z -]+(:| -) ' <file>`.
4. Split term from definition: `sed -E 's/^([^:]+): (.*)$/\t\1\t\2/'` (term, then definition, tab-separated).
5. Review the output; some matches may be list items, not definitions.
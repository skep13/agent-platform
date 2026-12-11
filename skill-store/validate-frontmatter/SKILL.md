---
name: validate-frontmatter
description: Check that markdown files start with parseable YAML frontmatter.
category: documents
---
Use when a folder of markdown files should all have name/description frontmatter.

1. A valid file starts with a line that is exactly `---`, has `key: *** lines,
   and closes with another `---` line.
2. Check one file:
   `head -1 f.md | grep -qx -- '---' && awk 'NR>1 && /^---$/{exit} NR>1{print}' f.md | grep -q ':' && echo OK`
3. Check many files and list the bad ones:
   `for f in *.md; do head -1 "$f" | grep -qx -- '---' || echo "NO FRONTMATTER: $f"; done`
4. To also require a name field: add `grep -q '^name:'` on the frontmatter block.
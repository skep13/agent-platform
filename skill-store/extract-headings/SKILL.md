---
name: extract-headings
description: Print the heading outline of a markdown file as an indented list.
category: documents
---
Use when you want a quick view of a document's structure without opening it.

1. Indented outline:
   `awk '/^#+ /{match($0,/^#+/); lvl=RLENGTH; h=$0; sub(/^#+ /,"",h); printf "%*s%s\n", (lvl-1)*2, "", h}' doc.md`
2. `#` becomes no indent, `##` two spaces, `###` four, and so on.
3. To include code fences safely, skip headings inside fences:
   `awk '/^```/{f=!f; next} !f && /^#+ /{...same as above...}' doc.md`
4. For a plain list without indentation: `grep '^#' doc.md`.
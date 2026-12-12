---
name: markdown-toc
description: Build a table of contents from the headings of a markdown file.
category: documents
---
Use when a long markdown document needs a clickable contents list.

1. List headings with anchor-friendly ids:
   `grep -n '^#' doc.md`
2. Build a markdown TOC with links (GitHub-style anchors):
   `awk '/^#+ /{h=$0; sub(/^#+ /,"",h); id=tolower(h); gsub(/[^a-z0-9 -]/,"",id); gsub(/ /,"-",id); match($0,/^#+/); lvl=RLENGTH; printf "%*s- [%s](#%s)\n", (lvl-1)*2, "", h, id}' doc.md`
3. Insert it after the first heading: put the awk output into a file and
   `sed -i '' '1r toc.md' doc.md` (macOS) to insert after line 1.
4. Check the anchor rule: lowercase, spaces to dashes, punctuation dropped.
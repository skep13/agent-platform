---
name: acronym-expand-first-use
description: Check that each acronym is spelled out at its first use in a document.
category: writing
---
Use when a document uses acronyms and you want to confirm each is defined once.

1. List the acronyms used (2+ capitals):
   `grep -oE '\b[A-Z]{2,}\b' <file> | sort | uniq -c | sort -rn`
2. For each, check it is expanded somewhere, usually as "Full Name (ACR)":
   `grep -nE '\([A-Z]{2,}\)' <file>`
3. An acronym with a `(ACR)` nearby is defined; one without may be undefined.
4. Common ones (HTTP, URL, API) often need no expansion; judge by audience.
5. Define on first use, then use the short form for the rest of the document.
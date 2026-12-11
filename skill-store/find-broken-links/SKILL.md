---
name: find-broken-links
description: Check the links on a page and report which ones do not resolve.
category: web
---
Use when you have an HTML page and want to know which of its links are dead.

1. Extract hrefs: `curl -sS -L <url> | grep -oiE 'href=["'"'"'][^"'"'"']*["'"'"']' | sed -E 's/href=["'"'"']//; s/["'"'"']$//' | sort -u`.
2. Resolve relative URLs against the page URL before checking (a href of `/a` needs the host).
3. Check each: `curl -sS -o /dev/null -w '%{http_code} %{url_effective}\n' -L --max-time 10 <link>`.
4. Non-2xx/3xx is broken. Skip `mailto:`, `tel:`, `javascript:` and fragment-only (`#`) links.
5. Be gentle: add a small delay between requests so you do not hammer the site.
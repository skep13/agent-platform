---
name: check-url-status
description: Report the HTTP status code of a URL without downloading the body.
category: web
---
Use when you want to know if a URL is up, and what it returns, quickly.

1. Status only, following redirects:
   `curl -sS -o /dev/null -w '%{http_code}\n' -L <url>`
2. With a timeout so a dead host does not hang: add `--max-time 10`.
3. See the redirect chain: `curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' -L <url>`.
4. Headers only (no body): `curl -sSI <url>` (HEAD request; some servers reject HEAD, then use `-o /dev/null` with GET).
5. 2xx/3xx is healthy; 4xx is client-side (bad path/auth); 5xx is server-side.
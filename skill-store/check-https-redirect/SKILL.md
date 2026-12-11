---
name: check-https-redirect
description: See whether an http:// URL redirects to https://, and where it lands.
category: web
---
Use when you want to confirm a site forces HTTPS and see the final URL.

1. Show the chain: `curl -sS -o /dev/null -L -w '%{url_effective}\n' http://<host>/`.
2. Count hops: `curl -sS -o /dev/null -L -w '%{num_redirects}\n' http://<host>/`.
3. See each redirect's Location header: `curl -sSI http://<host>/ | grep -iE '^(HTTP|location)'`.
4. A good setup redirects http to https in one hop (301 or 302) to the https URL.
5. If `%{url_effective}` is still http, the site is not forcing HTTPS.
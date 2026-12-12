---
name: robots-sitemap-check
description: Check a site's robots.txt and sitemap.xml before crawling or scraping it.
category: web
---
Use when you are about to crawl a website and want to see its rules and sitemap first.

1. robots.txt: `curl -sS -L --max-time 10 <url>/robots.txt`. A 404 means none (nothing explicitly disallowed).
2. Look for `Disallow:` lines (paths not to crawl) and `Sitemap:` lines (sitemap URLs).
3. sitemap.xml: `curl -sS -L --max-time 10 <url>/sitemap.xml`. It lists the site's URLs.
4. Count sitemap entries: `grep -c '<loc>' sitemap.xml`.
5. Respect robots.txt for any crawl; it is the site's stated preference.
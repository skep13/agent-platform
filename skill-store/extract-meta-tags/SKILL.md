---
name: extract-meta-tags
description: Pull the <meta> tags (description, viewport, og:*) out of an HTML page.
category: web
---
Use when you want the metadata of a page — description, Open Graph tags, viewport.

1. Fetch and list meta tags:
   `curl -sS -L <url> | grep -oiE '<meta[^>]*>' | head -40`
2. Just the description: `... | grep -oiE '<meta[^>]*name=["'"'"']description["'"'"'][^>]*>'`.
3. Open Graph tags: `... | grep -oiE '<meta[^>]*property=["'"'"']og:[^>]*>'`.
4. For cleaner parsing use python's html.parser or an HTML parser library; regex is fine for a quick look.
5. Meta tags are often on one long line; the grep above handles that.
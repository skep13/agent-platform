---
name: fetch-page-title
description: Print the <title> of a web page.
category: web
---
Use when you want just the title of a page, not the whole body.

1. Fetch and extract the title:
   `curl -sS -L <url> | grep -oiE '<title[^>]*>[^<]*' | head -1 | sed -E 's/<title[^>]*>//I'`
2. `-L` follows redirects; without it you may get the title of a redirect page.
3. The title may span lines or be empty; the regex above takes the first `<title>`.
4. For a cleaner job use python:
   `python3 -c "import sys,re,urllib.request; h=urllib.request.urlopen(sys.argv[1]).read().decode('utf-8','ignore'); m=re.search(r'<title[^>]*>(.*?)</title>',h,re.S|re.I); print(m.group(1).strip() if m else '(no title)')" <url>`
5. Set a timeout in real use; a slow host should not hang the script.
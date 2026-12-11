---
name: json-api-quick-check
description: Call a JSON API and check it returns valid JSON with an expected key.
category: web
---
Use when you want to confirm an API endpoint is up and shaped the way you expect.

1. Fetch and validate:
   `curl -sS -L --max-time 10 <url> | python3 -c "import json,sys; d=json.load(sys.stdin); assert 'items' in d; print('ok, keys:', list(d.keys()))"`
2. `json.load` raises if the body is not valid JSON (an error page, an empty body).
3. Check a specific key exists before using it; `assert 'key' in d` fails loudly otherwise.
4. Show the HTTP status too: `curl -sS -o /tmp/body -w '%{http_code}\n' <url>` then parse /tmp/body.
5. For a list endpoint, check `len(d)` and the type of the first element.
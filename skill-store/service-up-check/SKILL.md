---
name: service-up-check
description: Check whether a local service answers on its port, and what it is.
category: homelab
---
Use when you want to confirm a service you run is actually up.

1. Is the port open: see the port-open-check skill, or
   `nc -z -w 2 127.0.0.1 <port> && echo up || echo down`.
2. What process owns the port (macOS): `lsof -nP -iTCP:<port> -sTCP:LISTEN`.
3. On Linux: `ss -ltnp | grep :<port>` or `lsof -i :<port>`.
4. For an HTTP service, confirm it responds: `curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:<port>/`.
5. "Port open" means something is listening; it does not mean the service is healthy. Check a real endpoint too.
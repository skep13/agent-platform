---
name: port-open-check
description: Check whether a TCP port on a host is open, without a full scan.
category: homelab
---
Use when you want to know if a service is listening on a host:port.

1. With nc (netcat), 3 second timeout: `nc -z -w 3 <host> <port>` — exit 0 means open.
2. With bash (no nc needed): `(echo > /dev/tcp/<host>/<port>) 2>/dev/null && echo open || echo closed`.
3. With curl for HTTP services: `curl -sS -o /dev/null -w '%{http_code}\n' --max-time 5 http://<host>:<port>/`.
4. `-z` means "scan only, send no data"; drop it to actually connect.
5. Only check ports on machines you own or are allowed to test. Do not scan third parties.
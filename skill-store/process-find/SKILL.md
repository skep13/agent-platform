---
name: process-find
description: Find running processes by name, with their PID and command line.
category: homelab
---
Use when you want to know if something is running and under what command.

1. Find by name: `ps aux | grep <name> | grep -v grep`.
2. Cleaner: `pgrep -fl <name>` (prints PID and full command).
3. Just the PID: `pgrep -x <name>` (exact match) or `pgrep -f <name>` (matches full command line).
4. `ps aux` columns: USER PID %CPU %MEM ... COMMAND. The command is last.
5. To stop it: `kill <pid>` (graceful) or `kill -9 <pid>` (force, last resort). Only kill processes you own.
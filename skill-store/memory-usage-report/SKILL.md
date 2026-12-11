---
name: memory-usage-report
description: Report memory pressure and the top memory-using processes.
category: homelab
---
Use when you want to know if a machine is low on memory and what is using it.

1. macOS memory pressure: `memory_pressure` (built in) prints a percentage and state.
2. Top memory processes (macOS): `ps aux | sort -nr -k 4 | head -10` (sort by %MEM, column 4).
3. Linux: `free -h` shows total/used/free; look at the "available" column.
4. Swap usage: `sysctl vm.swapusage` (macOS) or `free -h` swap line (Linux).
5. Low free memory plus heavy swap means the machine is memory-bound. Find the top process and decide.
---
name: uptime-check
description: Report how long a machine has been up, and its load average.
category: homelab
---
Use when you want to know if a machine rebooted recently or is under load.

1. Uptime: `uptime` prints the current time, uptime, users, and load averages.
2. Uptime in a parseable form: `uptime | sed 's/.*up //; s/,.*//'` gives e.g. "3 days".
3. Boot time: `sysctl -n kern.boottime` (macOS) or `who -b` (Linux).
4. Load average is the three numbers at the end: 1, 5 and 15 minute averages.
5. Load above the number of CPU cores means the machine is busy. Check cores with `sysctl -n hw.ncpu` (macOS) or `nproc` (Linux).
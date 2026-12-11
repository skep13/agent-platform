---
name: log-rotate-check
description: Check whether log files in a folder are growing without rotation.
category: homelab
---
Use when you suspect logs are filling the disk because nothing trims them.

1. List log sizes: `ls -lhS <folder>/*.log` (largest first).
2. Find logs over a threshold (e.g. 100 MB): `find <folder> -name '*.log' -size +100M`.
3. Check for rotation config: `ls /etc/logrotate.d/ 2>/dev/null` (Linux) or look for a logrotate config mentioning the path.
4. A log with no rotation and growing size will eventually fill the disk.
5. Fix: add a logrotate entry, or cap the file with a size-based tool. Do not delete a log another process has open without restarting it.
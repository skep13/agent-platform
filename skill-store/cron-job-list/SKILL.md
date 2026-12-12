---
name: cron-job-list
description: List the cron jobs scheduled for the current user.
category: homelab
---
Use when you want to see what runs on a schedule.

1. Current user's crontab: `crontab -l`.
2. System-wide cron: `ls /etc/cron.d/ /etc/cron.daily/ 2>/dev/null` and `cat /etc/crontab`.
3. Each crontab line is: minute hour day month weekday command.
4. `*/5 * * * * cmd` means every 5 minutes; read fields left to right.
5. To see if a job ran, check its log or `grep CRON /var/log/syslog` (Linux). macOS logs cron differently.
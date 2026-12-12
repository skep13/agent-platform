---
name: notification-triage
description: Triage a notification log into urgent, routine and noise.
category: iphone
---
Use when you export or collect notifications and want to cut the noise.

1. List senders and counts: `grep -oE 'from [^:]+' notif.log | sort | uniq -c | sort -rn`.
2. Mark urgent keywords: `grep -iE 'urgent|asap|error|failed|deadline' notif.log`.
3. Group routine ones (calendar, reminders) separately from social apps.
4. Count notifications per hour to find spam bursts: `grep -oE '^[0-9]{2}' notif.log | sort | uniq -c`.
5. Mute or limit the top noise senders; keep urgent channels loud.
---
name: extract-emails
description: Pull email addresses out of a text file, deduplicated.
category: documents
---
Use when you need the addresses from a document, e.g. a contact list or a log.

1. Find addresses:
   `grep -oE '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' doc.txt | sort -u`
2. The pattern covers the common local@domain.tld shape. It will not catch
   unusual TLDs or quoted local parts; adjust if the source is odd.
3. To count unique addresses: append `| wc -l`.
4. To keep only work domains: `grep -vE '@(gmail|yahoo|hotmail)\.com'` after step 1.
---
name: work-with-data
description: Sums, totals, lists, tables, CSV and spreadsheets without mistakes. Splitting costs, joining files, counting, invoices, clean-up.
category: data
---
Use for any sum with more than two numbers, and for any list made from another file. Done in your head or copied by hand, they come out wrong. Write a short script.

1. **Look at the data first:** the head, the tail, the number of rows. Which separator? Is there a heading row? Which columns have gaps?
2. **Read what was asked, and any README beside the data.** It may say what a column means, or which rows don't count.
3. **Write the script to a file and run it.** Python has what you need: `csv`, `json`, `decimal`, `datetime`, `collections`.
4. **Let the script write the result.** Don't type its output into the file yourself.
5. **Check with a second sum** that must agree, then open the result and compare two rows with the source.

```python
import csv
from decimal import Decimal, ROUND_HALF_UP

with open("costs.csv", newline="", encoding="utf-8-sig") as f:
    rows = list(csv.DictReader(f))
total = sum(Decimal(r["amount"]) for r in rows)
vat = (total * Decimal("0.20")).quantize(Decimal("0.01"), ROUND_HALF_UP)
print(len(rows), "rows, total", total, "vat", vat)
```

## Traps

- **Money:** `Decimal`, or whole pence. Never `float`. Decide whether you round each line or the total, and say which.
- **Splitting costs:** the balances must add up to exactly 0. After the payments you suggest, work out everyone's balance again: all must be 0. Give the odd penny to someone, and say to whom.
- **CSV:** use the `csv` module, not `split(",")`. Fields hold commas, quotes and line breaks.
- **Spreadsheets:** `openpyxl` gives the formula, or the last value with `data_only=True`. Writing a file with it keeps no charts. Work on a copy.
- **Dates:** is 03/04 March or April? Look for a day above 12. Write dates as 2026-04-03.
- **Numbers as text:** "1,200", "£5", "12%", a minus at the end, brackets for minus. A phone number or a postcode is text: don't lose its first 0.
- **Joining:** does the key come once on each side? Count the rows before and after. List what found no partner.
- **The same person twice:** compare without capitals and spaces at the ends. Don't merge two people because their names are alike.
- **Order and duplicates:** keep the order unless asked. Say how many you dropped, and why.

Never invent a missing value. Leave it empty, and list it. Don't overwrite the original: write a new file, unless the owner asked for a change in place.

Report: where the result is, the main numbers, how many rows went in and came out, what you left out, and which check agreed.

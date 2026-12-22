"""A short, honest summary of a CSV table."""
import csv
import io
import statistics
import sys

text = sys.stdin.read().strip("\n")
try:
    dialect = csv.Sniffer().sniff(text[:4000], delimiters=",;\t|")
except csv.Error:
    dialect = csv.excel
rows = [r for r in csv.reader(io.StringIO(text), dialect) if any(c.strip() for c in r)]
if len(rows) < 2:
    sys.exit("give a header row and at least one row of data")
head, data = rows[0], rows[1:]
print(f"{len(data)} rows, {len(head)} columns")
uneven = [i for i, r in enumerate(data, 2) if len(r) != len(head)]
if uneven:
    print(f"Rows with the wrong number of columns: {', '.join(map(str, uneven[:10]))}{' and more' if len(uneven) > 10 else ''}")
for i, name in enumerate(head):
    cells = [r[i].strip() if i < len(r) else "" for r in data]
    full = [c for c in cells if c]
    gaps = f", {len(cells) - len(full)} empty" if len(full) < len(cells) else ""
    nums = []
    for c in full:
        try:
            nums.append(float(c.replace(",", "")))
        except ValueError:
            break
    if full and len(nums) == len(full):
        print(f"- {name}: numbers {min(nums):g} to {max(nums):g}, mean {statistics.mean(nums):.6g}, "
              f"median {statistics.median(nums):.6g}, total {sum(nums):.10g}{gaps}")
    else:
        kinds = sorted(set(full))
        print(f"- {name}: text, {len(kinds)} different{gaps}, e.g. {'; '.join(k[:40] for k in kinds[:3])}")

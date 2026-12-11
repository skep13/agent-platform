---
name: consistent-tense-check
description: Flag sentences that mix past and present tense verbs.
category: writing
---
Use when a narrative keeps slipping between past and present tense.

1. Find past-tense markers: `grep -inoE '\b(was|were|had|walked|said|went|made)\b' <file>`.
2. Find present-tense markers: `grep -inoE '\b(is|are|walks|says|goes|makes)\b' <file>`.
3. A document should mostly use one. If both lists are long, tenses are mixed.
4. Review the lines; pick past or present and rewrite the outliers.
5. Dialogue and quotes can legitimately shift tense; do not "fix" those.
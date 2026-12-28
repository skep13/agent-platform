---
name: accessible-ui
description: Check and fix accessibility of a page or app. Contrast, keyboard, focus, labels, headings, screen readers, motion.
category: design
---
Use when you build UI, or are asked whether people can use it. It follows WCAG 2.2, level AA. A tool finds perhaps a third of the problems, so do the parts by hand as well. Don't call a page "WCAG compliant": say what you checked and what you found.

## Contrast

Text needs 4.5 to 1 against what is behind it. Large text (24 px, or 19 px bold) needs 3 to 1. So do icons, field borders and focus rings. Measure, don't guess:

```sh
python3 - '#6b7280' '#ffffff' <<'PY'
import sys
def light(c):
    c = c.lstrip("#")
    c = "".join(x * 2 for x in c) if len(c) == 3 else c
    v = [int(c[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    r, g, b = [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in v]
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
a, b = sorted((light(sys.argv[1]), light(sys.argv[2])), reverse=True)
ratio = (a + 0.05) / (b + 0.05)
print(f"{ratio:.2f} to 1:", "fine for all text" if ratio >= 4.5 else "large text and icons only" if ratio >= 3 else "too low")
PY
```

Try every pair in light and in dark, with quiet text, text on the accent colour, placeholders and links among them. For a colour with transparency, work out what it looks like on its background first. Colour alone must not carry a meaning: add a word, an icon or an underline.

## Keyboard

1. Put the mouse away. Tab through the page. Everything you can click can be reached, in the order you read.
2. You always see where you are. `outline: none` without something better is a fault.
3. Enter and Space work buttons. Escape closes what opened. Focus goes back to what opened it.
4. No `tabindex` above 0. What is hidden can't be reached: use `hidden`, `inert` or `display: none`.
5. A sticky header doesn't cover the focused element: `scroll-padding-top`.
6. Anything done by dragging can be done with a button too.

## What a screen reader gets

- `<html lang="en">`, a `<title>` for each page, one `<h1>`, headings without a skipped level.
- `<header>`, `<nav>`, `<main>`, `<footer>`, and a link to skip to the main part.
- A name for every control: its text, its `<label>`, or `aria-label`. An icon beside text gets `aria-hidden="true"`.
- `alt` says what the picture tells. Decoration has `alt=""`, not a missing `alt`.
- What changes by itself is said: `role="status"` for news, `role="alert"` for errors that can't wait. The element is there before the text goes in.
- Use the real element before any `role`. A wrong `role` is worse than none.

## Also

- Text at 200 percent and a window of 320 px: nothing is lost.
- At least 24 by 24 px to press, better 44.
- Stop movement under `@media (prefers-reduced-motion: reduce)`. Nothing flashes more than three times a second.
- Fields keep what was typed after an error. Pasting a password works.

## With a tool

`npx --yes @axe-core/cli http://localhost:3000` or Lighthouse in Chrome, if the project may fetch them. Fix what they say, then still do the list above.

## Report

For each problem: where, who it stops, the fix. Put first what keeps someone from finishing at all.

---
name: design-review
description: Look over a finished page or screen and say what to fix first, or check your own UI work before calling it done.
category: design
---
Use after you build or change UI, and when someone asks what you think of a design.

## See the real thing

1. Open the page as people get it: the running app or the built file, not only the code. In Oriel, `show_preview` shows the owner a page; the browser opens one that runs.
2. Take it at 375 px and at about 1280 px wide, in light and dark if it has both.
3. If you can't look at pictures, say so. Then go through the measured checks below and leave the rest to the owner. Don't describe a look you didn't see.

## In this order

1. **Purpose.** In five seconds: what is this, and what do I do next? Is that the strongest thing on the page?
2. **Broken.** Sideways scrolling, overlaps, cut-off text, missing pictures, errors in the console, buttons that do nothing.
3. **States.** Empty, loading, failed, very long text, no connection.
4. **Reach.** Keyboard, focus you can see, contrast, labels. Load accessible-ui.
5. **Order.** One main heading, one main button. Squint: what stands out should be what matters.
6. **Consistency.** Count the font sizes, greys, radii and gaps in use. More than about six sizes or four greys means nobody chose.
7. **Words.** Buttons say what they do. No filler, no made-up figures, no Lorem ipsum, the same name for the same thing.
8. **Taste.** Does it look made for this subject, or could any product use it? Load ui-design.

## Measured

Run this in the page for sizes, colours and corners in use, small things to press (links inside text are let off) and controls without a name:

```js
(() => {
  const all = [...document.querySelectorAll("body *")].filter((e) => e.checkVisibility?.() ?? true);
  const count = (key) => Object.entries(all.reduce((n, e) => { const v = getComputedStyle(e)[key]; n[v] = (n[v] ?? 0) + 1; return n; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 12);
  const controls = all.filter((e) => e.matches("button, a[href], input:not([type=hidden]), select, textarea, [role=button]"));
  const name = (e) => (e.getAttribute("aria-label") || (e.getAttribute("aria-labelledby") && "ok") || e.labels?.[0]?.textContent || e.textContent || e.querySelector("img[alt]")?.alt || e.title || "").trim();
  return {
    sizes: count("fontSize"), colours: count("color"), corners: count("borderRadius"),
    tooSmall: controls.filter((e) => { const r = e.getBoundingClientRect(); return !e.matches("p a, li a") && (r.width < 24 || r.height < 24); }).map((e) => e.outerHTML.slice(0, 90)),
    noName: controls.filter((e) => !name(e)).map((e) => e.outerHTML.slice(0, 90)),
    noAlt: [...document.images].filter((i) => !i.hasAttribute("alt")).map((i) => i.src.slice(-60)),
    scrollsSideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  };
})();
```

## Say it

- Start with the verdict in a sentence, then at most five points, the worst first.
- Each point: where it is, why it matters to the person using it, and the exact change ("raise the quiet text from #9ca3af to #6b7280: 2.5 to 4.8 to 1").
- Say what works and should stay, if something does. Don't make up praise.
- Mark taste as taste. "Too low to read" is a fault, "I would use green" isn't.
- For your own work, fix the faults before you report, look again, and say what you looked at and at which widths.

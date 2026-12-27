---
name: responsive-layout
description: Lay out a page with grid and flex so it works from phone to wide screen, and fix sideways scrolling, squashed or cut-off parts.
category: design
---
Use when you lay out a page, or when something overflows, squashes or looks wrong at some width.

## Start

- `<meta name="viewport" content="width=device-width, initial-scale=1">` must be there. Without it a phone shows the wide page, shrunk.
- `*, *::before, *::after { box-sizing: border-box; }` and `img, video, svg { max-width: 100%; height: auto; }`.
- Write the phone first, one column. Add columns with `min-width` where the content has room, not at the width of some device.

## Which tool

- **Grid** when you decide the columns. **Flex** when the content decides, in one row.
- Cards that fit as many as they can, without a breakpoint:
  `grid-template-columns: repeat(auto-fill, minmax(min(100%, 16rem), 1fr));`
- Sidebar and page: `grid-template-columns: 16rem minmax(0, 1fr);`, one column below about 48rem.
- A row that wraps: `display: flex; flex-wrap: wrap; gap: 0.75rem;`
- A page with its foot at the bottom: `body { min-height: 100dvh; display: grid; grid-template-rows: auto 1fr auto; }`
- A readable column: `width: min(100% - 2rem, 65ch); margin-inline: auto;`
- A part that must fit where it is put: `container-type: inline-size` on its parent, `@container (min-width: 30rem)` for the change.
- Sizes that grow with the window: `font-size: clamp(1.75rem, 1.2rem + 2.5vw, 3rem);`. Keep a `rem` in the middle, or zoom stops working.

Use `gap` for the space between things. Margins between siblings go wrong when one is hidden.

## When it goes wrong

| What you see | Usual cause | Fix |
| --- | --- | --- |
| the page scrolls sideways | something wider than the window | find it with the script below |
| a grid column is wider than its share | `1fr` won't go below its content | `minmax(0, 1fr)` |
| a flex child won't shrink, text won't cut | its smallest size is its content | `min-width: 0` on the child |
| a long address or word sticks out | no place to break | `overflow-wrap: anywhere` |
| `100vh` is cut off on a phone | the browser's bars | `100dvh` |
| `100vw` makes it scroll | it counts the scrollbar | `100%` |
| sticky doesn't stick | a parent has `overflow: hidden` or `auto` | take it off, or use `clip` |
| `z-index` does nothing | a parent made its own layer (`transform`, `opacity`) | raise the parent, or use `<dialog>` or `popover` |
| content under the phone's notch or bar | no safe area | `padding-bottom: env(safe-area-inset-bottom)` and `viewport-fit=cover` |
| the page jumps while it loads | pictures without a size | `width` and `height` on `<img>`, or `aspect-ratio` |

Don't hide sideways scrolling with `overflow-x: hidden` on the body. The part is still too wide, and now it is cut off.

## Find what is too wide

Run it in the page:

```js
[...document.querySelectorAll("body *")]
  .filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1)
  .map((e) => `${e.tagName.toLowerCase()}.${e.getAttribute("class") ?? ""} ${Math.round(e.getBoundingClientRect().right)}`);
```

The deepest one in the list is the cause. The others hold it. Parts inside a box that scrolls by itself are fine.

## Check it

Widths 320, 375, 768, 1024 and 1440, and the text at 200 percent. At each: nothing scrolls sideways, nothing overlaps, and buttons are easy to press. Drag the window slowly from narrow to wide as well: things break between the widths people test.

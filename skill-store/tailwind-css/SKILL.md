---
name: tailwind-css
description: Write, fix or upgrade Tailwind CSS, version 3 or 4. Theme, dark mode, renamed classes, and classes that do nothing.
category: design
---
Use when a project has Tailwind, or is about to. Version 4 is set up differently from version 3, and older examples are mostly version 3. Find out which one it is first.

## Which version

```sh
grep -m1 '"version"' node_modules/tailwindcss/package.json || grep -h '"tailwindcss"' package.json
```

- CSS with `@import "tailwindcss"` is version 4. `@tailwind base;` is version 3.
- Keep the version the project has, unless you were asked to upgrade. A `tailwind.config.js` in version 4 is only read when the CSS says `@config "./tailwind.config.js";`.

## Set up version 4

With Vite: `npm install tailwindcss @tailwindcss/vite`, then add `tailwindcss()` from `@tailwindcss/vite` to `plugins`. With PostCSS: `@tailwindcss/postcss`. By itself: `npx @tailwindcss/cli -i in.css -o out.css`. No `content` list: it finds the files, and skips what `.gitignore` names. Point it at others with `@source "../shared/ui";`.

```css
@import "tailwindcss";

@theme {
  --font-display: "Fraunces", serif;     /* font-display */
  --color-surface: oklch(0.98 0.005 180); /* bg-surface, border-surface ... */
  --color-accent: oklch(0.55 0.1 185);
  --radius-panel: 1rem;                   /* rounded-panel */
}
```

A name in `@theme` makes the classes. A plain variable in `:root` doesn't. For colours that change with light and dark, put the values in `:root` and `.dark`, and map them once:

```css
@custom-variant dark (&:where(.dark, .dark *)); /* only for a .dark class: without it dark: follows the system */
:root { --surface: white; }
.dark { --surface: oklch(0.2 0.01 180); }
@theme inline { --color-surface: var(--surface); }
```

## A class that does nothing

1. **The name is put together in code.** Tailwind reads files as text, so `bg-${colour}-500` is never made. Write whole names in a map: `{ ok: "bg-green-600", bad: "bg-red-600" }[state]`. For names that come from data: `@source inline("bg-red-600");`.
2. **The file isn't looked at:** it is ignored by git, or in a package. Add `@source`.
3. **Two classes set the same thing** (`p-2 p-4`). The order in `class` doesn't decide. Keep one. In a component that takes `className`, join with `tailwind-merge`.
4. **The name is from the other version.** See below.
5. **It is in a CSS module or a Vue or Svelte `<style>`.** Add `@reference "../app.css";` at its top before `@apply`.

## Names that changed from 3 to 4

| Version 3 | Version 4 | The old name in version 4 |
| --- | --- | --- |
| `shadow-sm`, `shadow` | `shadow-xs`, `shadow-sm` | `shadow-sm` is now a size larger |
| `rounded-sm`, `rounded` | `rounded-xs`, `rounded-sm` | `rounded-sm` is now a size larger |
| `blur-sm`, `blur` | `blur-xs`, `blur-sm` | `blur-sm` is now a size larger |
| `ring` | `ring-3` | now 1 px, was 3 |
| `outline-none` | `outline-hidden` | now also hides it in high-contrast mode |
| `bg-[--accent]` | `bg-(--accent)` | makes broken CSS |
| `bg-black bg-opacity-50` | `bg-black/50` | makes nothing |
| `flex-shrink-0`, `flex-grow` | `shrink-0`, `grow` | still works |
| `bg-gradient-to-r` | `bg-linear-to-r` | still works |
| `!flex` | `flex!` | still works |
| `@layer utilities { .x {} }` | `@utility x {}` | `x` works, `md:x` makes nothing |

Nothing warns you about the first six. Also: a border without a colour is now the text's colour, not grey; buttons have the normal arrow pointer; `hover:` only works where there is a real pointer. To upgrade a project, commit first and run `npx @tailwindcss/upgrade`, then look at the pages.

## Write it well

- Use the scale and the theme. `p-[13px]` or `text-[#0f766e]` twice means a theme value is missing.
- Start with the phone: classes without a prefix are for every width, `md:` is for that width and up.
- Space children with `gap-4` in a `flex` or `grid`, not with margins or `space-y-4`.
- `size-10` for equal width and height. `min-w-0` on a flex child that must shrink, `truncate` on its text.
- A part that depends on its own width: `@container` on the parent, `@md:grid-cols-2` on the child. Built in from version 4.
- State from a parent: `group` and `group-hover:`. From a sibling: `peer` and `peer-invalid:`. From attributes: `aria-expanded:`, `data-[state=open]:`.
- Every control: `focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent`. Never take the outline away without putting one back.
- The same long list of classes three times is a component, not an `@apply`.
- `motion-reduce:transition-none` where something moves.

## Check it

Build, then look for the class in the CSS that came out. A class that isn't there was never made:

```sh
npx @tailwindcss/cli -i src/app.css -o /tmp/out.css && grep -c 'bg-accent' /tmp/out.css
```

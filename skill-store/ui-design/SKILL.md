---
name: ui-design
description: Design a page, app screen or component so it looks considered. Type, colour, spacing and hierarchy, for new UI or a redesign.
category: design
---
Use when you make a new page or screen, or are asked to make one look better. For how to write the classes, load tailwind-css too.

## First

1. Look for what exists: a design file, tokens, CSS variables, a component folder, a logo. If the project has a look, follow it exactly. The rest of this is for what it leaves open.
2. Say to yourself in one sentence who uses this screen and the one thing they came to do. That thing is the largest or strongest element. There is one, not three.
3. Pick a direction that comes from the subject, and name it in a few words ("a printed timetable", "a quiet workshop manual"). Decide type, colour and shape from it.

## Decide these before you write markup

Write them down as CSS variables, then use nothing else.

- **Type:** one or two families. A text face for reading and, if it helps, one with character for headings. Sizes on a scale, for example 14, 16, 20, 25, 31, 39 px. Body text 16 px or more, line height 1.5 to 1.65. Headings 1.05 to 1.25.
- **Colour:** a background, a raised surface, text, quiet text, a line colour, and one accent. The accent marks what can be pressed or what is chosen, and nothing else. Red, amber and green are for states. Tint the greys slightly towards the accent.
- **Space:** a scale of 4, 8, 12, 16, 24, 32, 48, 64, 96 px. Things that belong together sit closer than things that don't: the gap inside a group is at most half the gap around it.
- **Shape:** one corner radius for controls and one for panels. An inner corner is the outer radius minus the padding between them.
- **Depth:** choose lines, or shadows, or a change of background. Not all three on one element.

## Make the order clear

- Set apart by size, weight and colour, in that order. If everything is bold, nothing is.
- Make labels quieter than the values they name.
- Align to few edges. Left-align text. Centre only short headings.
- Keep lines of text to 45 to 75 characters (`max-width: 65ch`).
- Numbers in columns: right-aligned, `font-variant-numeric: tabular-nums`.
- Use the words and facts you were given. Prices, addresses, phone numbers, email addresses, opening times, names, reviews and figures come from the owner or the project. If one is missing, leave it out, or put `[price]` in its place, and list the gaps when you report. Never make one up, not even as an example.
- Try it with a long name and with an empty list.

## Signs of a design nobody decided

Take these out unless the project's look asks for them:

- a purple to blue gradient, gradient text, glowing blurs behind the header
- three equal cards, each with an icon in a tinted circle, a heading and two lines
- a small label in capitals above the heading, numbers such as 01 and 02 in front of headings, a badge on everything
- emoji as icons
- a card inside a card inside a card
- everything centred, everything fading in on scroll
- cream paper with a serif and terracotta, or near-black with one neon colour, when nothing about the subject suggests it

## Motion

Use it to show what changed: 120 to 200 ms for a control, up to 300 ms for a panel, `ease-out` when something arrives. Move `transform` and `opacity` only. Put it inside `@media (prefers-reduced-motion: no-preference)`.

## Before you say it is done

Look at it at 375 px and at a wide window, light and dark if it has both, with long and with missing content. Load design-review for the list. If you can't see pictures, say so, and say what you checked instead.

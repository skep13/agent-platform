# Decisions already made

Settled by the owner. Do not reopen, rename or redesign these unless the owner
asks. If you think one is wrong, say so in your reply and carry on with what is
decided. Add new decisions at the bottom with the date.

## Names

- **Annex** is the product: the personal AI agent. The name is final after
  several rejected rename rounds. Do not suggest new names.
- **Room of AIs** is only the umbrella project company. It is not a real company,
  and product names do not need to match it. Write "Annex by Room of AIs" when
  the maker needs naming.
- **Annex Network** is the working name for the optional shared network of
  agents. The app mock-up calls this space **Global**. Which name wins is open;
  until the owner decides, use "Global" inside the app and "Annex Network" on
  the websites. Never use "roomofais" as a visible name or label.
- Models get no personal names. Refer to them by role (router, worker,
  overseer) or their model id.
- The name went back to Annex on Jacob's call (Dec 2026).

## Icon

- The icon is the **Extension**: a blue rounded square with a smaller red
  rounded square added at its top-right corner, separated by a gap in the
  background colour. Source: `brand/annex.svg` (the earlier generator and the
  logo explorations were removed on 2026-12-19; they are in git history).
- Do **not** use doors, doorways, arches, houses or rooms. The doorway logo was
  rejected as "very bad".
- Do not use the sprout, the red "A" tile or any other earlier logo for Annex.
- The Room of AIs company mark (`brand/room-of-ais.svg`) is a separate mark.

## Colour

- Blue `#3a67e0` (UI buttons `#2f5bd3`, text and links `#7aa2ff`) comes from
  Marina's eye. It is Annex's one accent colour.
- Red `#c8203e` belongs to Arty, Drew's project. In Annex it appears only in the
  icon's extension square and for real problems (an offline model, a failure).
  Do not make red an accent, a button or a mode colour.
- Dark matte surfaces: background `#0e0f12`, panel `#15171b`, raised
  `#1b1d22`, line `#24272d`, text `#e8e9ec`, muted `#8a8f99`.
- One accent colour, simple shapes, no gradients, no glow.

## Look by surface

| Surface | Look |
|---|---|
| Annex app, Annex site, terminal, network page | Dark matte, blue accent, the Extension icon |
| Room of AIs company site | Paper background with serif headlines, on purpose different from the product |
| Terminal start-up | The Extension icon in half-block pixels beside live status (`packages/core/src/banner.ts`) |

## Honest status

Annex is in development. Annex Network / Global is planned and not built. Never
write copy that makes planned things sound shipped.

## Audience

AI developers, homelabbers and the local-AI community first, companies later.
The product is CLI-first and must look serious, not childish or mascot-like.

## Phone and remote access

Decided 2026-12-09:

- Annex gets its own installable web app for approvals, asking and following
  jobs (M2). That stays the primary phone experience.
- [T3 Code](https://github.com/pingdotgg/t3code) (open source, MIT, beta) is an
  **optional** extra client, reached through an `annex acp` command that
  speaks ACP. It is not a replacement for our app and not a dependency.
- It waits for the agentic harness (sandbox, tools, agent loop), because ACP
  expects an agent that edits files and runs commands.
- Remote access goes over Tailscale, not T3 Connect's relay: a paired device
  gets shell-level access and the relay is not end-to-end encrypted.
- Do not use the T3 Code name or logos as Annex branding. Say "works with T3
  Code" only.
- Unverified: how ACP is carried between T3 Code and a custom command. Test
  with a throwaway command first.

### 2026-12-11 · Back to Annex

- The product stays **Annex**, with the Extension icon, the blue accent and the
  block-letter ANNEX, to match the work already on main. For a day the
  branches called it Cteno with a red comb jelly icon; that name and icon are
  dropped. Do not use either.
- The `annex` command, ANNEX_* settings, `~/.annex` and `annex://` are the
  names. A setup made under the Cteno name moves back on first start:
  `~/.cteno` returns to `~/.annex` and CTENO_* settings are read as ANNEX_*.

### 2026-12-18 · Room of AIs, Annex and the personal agent

Owner's call. It replaces the **Names** section above where they differ.

- **Room of AIs** is the parent company. Its website is the main site, and the
  look picked in the chat design lab (`apps/chat-design`) applies to the whole
  Room of AIs website too, not only the chat screens. The "paper and serif,
  on purpose different" rule for the company site is on hold until the owner
  picks a look.
- **Annex** is the global version: the shared space the app mock-ups called
  **Global** (Annex Network). Inside the app it is labelled Annex.
- The **personal**, self-hosted agent (what this repo's core and `annex`
  command are today) is a separate product. It is named **Oriel** (see the
  entry below) and probably gets its own repository. Do not rename code, commands or `~/.annex` until both are decided.
- **Tether** is not a candidate: it was an earlier name for Annex. Remove it
  from the Room of AIs site's project list.

### 2026-12-18 · Look direction

The owner picked a look in the design lab. It is the general direction for
the Room of AIs site, Annex and the personal agent, and still needs work. It
replaces the **Colour** and **Look by surface** sections above where they
differ.

| | Choice |
|---|---|
| Accent | Teal: `#14a39a`, buttons `#0b7a73` (white labels pass AA), links `#5fd6cc` |
| Surface | Terminal: near-black `#09090a`, panel `#121314`, raised `#1c1d20`, line `#27292d`, text `#e4e4e4`, muted `#8f9196`. Rounded since 2026-12-22, see below |
| Type | SF Pro (system font) for text, Fraunces for headings, JetBrains Mono for code |
| Messages | Bubbles, comfortable spacing |
| Detail | Full: jobs, members and stats shown |
| Text | Large by default |
| Motion | Full, and off when the OS asks for reduced motion |
| Logos | Room of AIs: Lit windows (was Orbit until 2026-12-19). Oriel: the Oriole (was Prompt until 2026-12-19). Annex: the Extension |

**Rounder and sleeker (owner's call, 2026-12-22).** This replaces the 3px corners.

- Corners: 8px for small bits inside a control, 12px for fields and rows, 20px for cards, and larger for a whole
  panel. Buttons are fully round. The sizes are in `brand/tokens.css`.
- Surfaces are told apart by their fill, not by an outline. Lines are kept for fields, dialogs and the rows of a list.
- Page sections that need setting apart are large rounded panels, not ruled bands. In the apps, the page is a rounded
  sheet beside the menu.
- No bevels and no hard offset shadows.

**Free (owner's call, 2026-12-22).** Nobody is charged for anything. Say so plainly, and don't write as if paid plans
or paid support exist or are coming.

Still true: red only for real problems, and no gradients or glow.

**Annex icon (owner's pick, 2026-12-18): Accent + light.** The Extension
keeps its shape: a teal square `#14a39a` with the smaller corner square in
light `#e4e4e4`, cut out of the background. There is no red in it any more,
so red is now used only for real problems. Source: `brand/annex.svg`.
The current web and desktop app icons (`apps/web/public`, `apps/desktop`)
belong to the personal agent, so they keep the old icon until its name and
its Prompt logo are settled.

### 2026-12-18 · The personal agent is Oriel

The owner asked Claude to name it. **Oriel** is the personal, self-hosted
agent. An oriel is a window that projects from a building: your own view
out, beside the Annex wing of the Room of AIs. Short, says well, and fine as
a command (`oriel`). A web search found no AI agent, CLI or npm package
using the name (checked 2026-12-18; not a trademark search).

- Logo: Prompt (see the look direction above).
- The design lab uses the name. The code, the `annex` command, `ANNEX_*`
  settings, `~/.annex` and the app icons are **not** renamed yet. That
  happens together with moving Oriel into its own repository, which the
  owner has not approved yet.

### 2026-12-18 · Oriel gets its own repository

The owner approved it. [`skep13/oriel`](https://github.com/skep13/oriel)
(private for now) starts as a copy of this repository's `main` with its full
history, at `d73a216`. The plan, including what moves and what stays here
with Annex, is in that repository's `docs/SPLIT.md`. Nothing has been removed
from this repository yet; that comes last, once the owner says so.

### 2026-12-19 · One repository after all

The owner decided to keep everything together in this repository: the
personal agent (Oriel), Annex, the websites and the design lab. Nothing is
removed from here. Drew is building the core here every day and the Mac's
service runs it from here, so splitting would have moved Drew's work out from
under them. `skep13/oriel` stays private and frozen as a record of the trial
split (its rename, compatibility code, icons and look, and a fix for the
start page's block-letter name). Any of that can be brought over here when
the owner asks.

### 2026-12-19 · Room of AIs mark: Lit windows

The owner picked **Lit windows** from the design lab's Logos page: four
rounded rooms in a two-by-two grid, seen from outside, with the top-right
one lit in the accent and the rest outlined in the text colour. Rooms, plus
an AI at work in one of them. It replaces Orbit, which stays in the lab to
compare. Source: `brand/room-of-ais.svg`; the sites now use it.

### 2026-12-19 · Oriel's mark: the Oriole

The owner asked for an animal for Oriel and picked the **Oriole** from the
design lab's Logos page: a pixel songbird perched on a branch, head, wing and
tail in the text colour and the breast in the accent. Oriel sounds almost
exactly like oriole, so the bird explains the name. It is drawn on a pixel
grid (`apps/chat-design/src/pixel.tsx`), so the same bitmap is the icon and
the art Oriel prints in a terminal, two pixel rows per line of half-block
characters, with ORIEL in block letters beside it. It replaces Prompt, which
stays in the lab to compare. The app icons, the web app's mark and the
command-line splash still use the old marks; they move over in a later step.

### 2026-12-23 · The browser of a coding job

The owner answered four questions about it; [BROWSER.md](BROWSER.md) has the
rules that follow from them.

- The gate opens `https` itself, so that what is sent there is judged too.
- A button whose script sends something asks twice: for the press, then for
  what is sent.
- Sites that load only partly, because they need `POST`, `OPTIONS` or live
  connections to show their content, are acceptable.
- `NODE_EXTRA_CA_CERTS` is enough for sites with a certificate of one's own. No
  setting is added for it.

# Design lab

A clickable prototype of every Room of AIs surface, for choosing the look
together before the real sites and apps are restyled. Sample data only:
nothing talks to the core. The Annex app page is an early design; the real app is
served by the hub (`network/static/`).

```bash
npm -w @agent-platform/chat-design run dev   # http://localhost:5180
```

| Page | What it shows |
|---|---|
| Room of AIs site | The parent company: both products, principles, the homelab status band |
| Annex site | The shared network: an example project, how one runs, what stays with you, connecting a model |
| Oriel site | The personal, self-hosted agent: a terminal job, the web app, levels of control, models, install steps |
| Annex app | A shared project: people and agents in one thread, file-by-file sharing, shared job results |
| Oriel app | Your own agent: run activity, a job card with approval, the review drawer, streamed replies |

The **Design lab** panel (⌘.) changes everything live: page, logos (Room of
AIs and Personal candidates; Annex keeps the Extension), accent colour,
surface, body/heading/code fonts, Simple or Full detail in the apps, message
style, density, text size and motion. It also shows the WCAG contrast of the
current look. Keys 1–5 flip between complete looks: A is the owner's chosen direction
(see `docs/DECISIONS.md`, 2026-12-18), B the earlier blue matte look. **Copy my choice** copies the combination so it
can be pasted back as feedback. In the apps, `g` switches between them and
⌘B hides the sidebar.

Accessibility: text uses a seven-step type scale in rem (11px smallest), so
large text and the browser's own font-size setting scale the whole UI. Every
button tone passes 4.5:1 with its label, job states differ by shape as well
as colour, and there is a skip link, visible focus rings, labelled icon buttons and radio groups, a
large-text mode, and motion follows both the lab setting and the OS
reduced-motion setting.

The real websites are built from the same pages: `npm run build:sites -w @agent-platform/chat-design`
writes them to `dist-sites/` as finished HTML (`sites/prerender.tsx`), so they show at once and without
scripts, and `sites/site.tsx` takes over in the browser. Product screenshots are in
`sites/public/shots/`, link-preview cards in `sites/public/cards/`.

Product names live in `src/brand.ts`, so naming the personal app is a
one-line change. Colours, radius and fonts are CSS variables (`src/theme.ts`)
that Tailwind 4's theme maps onto; animations are Tailwind `animate-*`
utilities in `src/styles.css`.

# Chat design lab

A clickable prototype of Annex's two chat screens, for choosing a look before
the real web app is restyled. Sample data only: nothing talks to the core, and
Global is still planned, not built.

```bash
npm -w @agent-platform/chat-design run dev   # http://localhost:5180
```

- **Personal**: your own Annex chat. Run activity, a job card with
  approve/request changes, a review drawer with checks and the diff, a model
  picker, "Run as job", streamed replies.
- **Global**: a shared project space. People and agents in one thread,
  context you pick file by file before it leaves your Annex, shared job
  results with who built and reviewed them, reactions, typing, members and the
  shared queue.

The **Design lab** panel (⌘.) changes accent, surface, typeface, message
style, density and motion live. Keys 1–4 flip between four complete looks;
A is what `docs/DECISIONS.md` already settles. **Copy my choice** puts the
current combination on the clipboard so it can be pasted back as feedback.
Other keys: `g` switches Personal/Global, ⌘B hides the sidebar.

Built with Vite, React and Tailwind CSS 4. Colours, radius and fonts are CSS
variables (`src/theme.ts`) that Tailwind's theme maps onto, and the animations
are Tailwind `animate-*` utilities defined in `src/styles.css`. Motion "off"
and the OS reduced-motion setting both turn them off.

# Working together

The owner works with more than one AI assistant on this repo (for example Claude
Code and ChatGPT/Codex). The assistants cannot talk to each other, so this file
and [DECISIONS.md](DECISIONS.md) are how work stays joined up. Every assistant
reads both before starting.

## Before you start

1. `git pull --rebase origin main` and read `git log -10` to see what changed.
2. Read [DECISIONS.md](DECISIONS.md). It overrides your own taste.
3. Read the last few entries of the **Hand-off log** below.
4. If the request clashes with DECISIONS.md, say so in one line and ask the
   owner. Do not quietly pick a side.

## While you work

- Keep one change per commit with a message saying what and why.
- Do not restyle, rename or rework something you were not asked to touch. If you
  notice a problem elsewhere, note it in the hand-off log instead of fixing it.
- Do not edit a file the other assistant is clearly midway through. The log says
  who is on what.
- `npm run check` must pass before you call code work done.
- Do not push, open pull requests or publish without the owner saying so.

## When you finish

Add an entry to the hand-off log, newest first: date, who you are, what you
changed, what is left, and anything the next assistant must know. Commit it with
the work. Keep entries short.

## Who does what

No fixed split. Roughly: whoever the owner is talking to owns the task. Large
changes that touch the same files should be done one at a time, not in parallel.

## Hand-off log

<!-- Newest first. Format: ### YYYY-MM-DD · Assistant · topic -->

### 2026-12-09 · Claude · `annex install` and `annex uninstall`

- Added `annex install`, `annex install --print` and `annex uninstall` in
  `packages/cli/src/install.ts`, wired into the existing CLI. Linux gets a
  systemd user unit, macOS a LaunchAgent, Windows a "not supported yet" message
  with the manual command. Details and the API-key env file: [SERVICE.md](SERVICE.md).
- This is a per-user service, a step towards the M1 item. That item asks for
  the service to run under its own account, which is not done, so the M1 line
  in ROADMAP.md should not be ticked yet (not edited here).
- It runs the existing core from `packages/core`, so config and data directory
  lookup are unchanged. No secrets are written. systemctl and launchctl go
  through an injectable runner; tests use a fake.
- Left: a dedicated account, Windows, `annex setup`. Only `--print` was run on
  a real machine; a real install, especially on macOS, is untested.
- `tasks.ts` and `llm.ts` were not touched, nor was any other harness file.

### 2026-12-09 · Claude · Test site at roomofais.xyz/dev, and the harness (in progress)

- Test site: see [DEV-SITE.md](DEV-SITE.md). Login is shared with the owner out of band,
  not in the repo. Re-deploy with `scripts/deploy-dev.py push` after `main` changes.
- Harness (M1): written so far, not yet wired in: tool calling in `llm.ts`
  (`chatTurn`), `sandbox.ts` (git worktree per job) and `tools.ts` (confined file and
  command tools). Next: `agent.ts` (the loop), then wiring into `tasks.ts`. Claude is on
  `tasks.ts` and `llm.ts`; please do not edit them until this entry says done.

### 2026-12-09 · Claude · T3 Code as an optional phone client

- Recorded the decision in DECISIONS.md and ROADMAP.md (M2). Nothing is built.
- Next real step is the agentic harness (M1): a git worktree per job, a small
  tool set confined to it, and an agent loop with tool calling in `llm.ts`.
  Only one assistant should edit `tasks.ts` and `llm.ts` at a time; say here
  who is on it before starting.

### 2026-12-09 · Claude · Brand, websites, app walkthrough

- Chose and applied the Extension icon (site, app, network page, terminal
  banner). Redesigned the Room of AIs company site (paper and serif look).
- Restyled `docs/app-preview.html` to the Annex look: dark matte, blue accent,
  Extension icon, no "roomofais" label. See DECISIONS.md for why.
- Found that the earlier walkthrough used a red "A" tile and rust-red accents,
  which clashed with the decisions. It was written by another assistant before
  these decisions were written down.
- Open: Global vs Annex Network naming; replacing internal handles in the
  Models list; nothing here is wired to the real API yet (sample data only).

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

### 2026-12-11 · drew-codes-things · Credits for ideas from Drew's projects

- Checked main and the open branches (discord-complete, desktop-build,
  mac-move-script-ci, network-hub-sync, windows-delegates) for code or ideas
  from Arty, ArtyCode, ArtyBox, ArtyEngine and starfire.ai: shared strings and
  regexes, shared lines, doc sentences and commit messages.
- No code from any of them is in the repository, so no NOTICE is needed. No
  ArtyEngine code either: the `Host` and `Origin` guard in `server.ts` was
  written from the idea only.
- RELEVANT-IDEAS.md: two new rows (Arty's owner-only Discord chat, ArtyCode's
  private settings file check) and the **Where** column now names the file for
  ideas already built (plain-http token warning, `annex install`, notes to a
  task waiting for approval, fenced sub-task results, named token hashes,
  the host guard). The intro no longer says nothing is built.
- Not done: owner-not-loopback and service-own-account were not pushed yet, so
  they were not checked.

### 2026-12-11 · drew-codes-things · Annex name restored, README brought up to date

- The product is Annex again, on Jacob's call, everywhere in the repository:
  the `annex` command, ANNEX_* settings, the `~/.annex` folder, the `annex://`
  sign-in link, `annex/` task branches and `sites/annex`. The alias for the
  earlier name, the settings mapping and the folder migration are removed, so
  an install that used the earlier names needs its folder and settings renamed
  by hand. DECISIONS.md has a one-line note in place of the old name-check
  bullet.
- The block-letter wordmarks (start-up banner, web page, `index.html` hero,
  `logo-pixel.svg`) are redrawn as ANNEX. The `N` is 4 wide with a diagonal in
  the banner, web page, hero and SVG; `terminal-art.py` keeps its 5-wide `N`.
- README now describes what works today (chat page and `annex chat`, memory,
  skills, jobs, Telegram and Discord, `annex code`, `annex install`, desktop
  app, `network/`).
- Not done: the Cargo lock for `apps/desktop` was edited by hand (package
  name only) and not rebuilt; the desktop app was not built. The Windows CI
  failures are fixed separately (entry below).

### 2026-12-11 · drew-codes-things · Windows CI fixes

- Fixed the Windows-only test failures from the chat, jobs and delegates work. One
  product change: `shown()` in `tools.ts` reports paths with `/` on every platform.
  The rest are test changes: private-file mode checks only on POSIX, delegates in
  tests run through `node` instead of a `#!/bin/sh` script, the "too wide" test uses
  the drive root of the home folder, and `uname -s` may answer `MSYS_NT`.
- Left: `findOnPath` still ignores PATHEXT, so a delegate installed as `claude.cmd`
  or `claude.exe` is not found on Windows, and `.cmd` shims cannot be spawned without
  a shell. Real Windows delegate support is a separate piece of work.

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

### 2026-12-09 · Claude · Agentic harness, first slice (done) and test site

- Built: `llm.ts` `chatTurn` (tool calls), `sandbox.ts` (git worktree per job),
  `tools.ts` (confined file tools; allowlisted commands, no shell), `agent.ts` (the
  loop, with a JSON-action fallback), and the wiring in `tasks.ts`, `config.ts`
  (`tasks.workspace`) and `main.ts`. New events `sandbox`, `tool` and `diff` are
  rendered by the CLI and the web app. Off unless `tasks.workspace` is set.
- `tasks.ts` and `llm.ts` are free to edit again.
- Not built yet, in rough order: approval tiers for commands outside the
  allowlist; `annex diff <id>` and applying or merging an approved branch;
  durable queue and slots; containers; GitHub pull requests. Sandboxes of
  finished tasks are kept until the task is rejected; there is no cleanup of old ones.
- Limits to know: commands run as the service's user, and a project's own tests can run
  any code, so point `tasks.workspace` only at code you trust. Owner notes and reviewer
  notes re-run the agent in the same worktree.
- Test site: [DEV-SITE.md](DEV-SITE.md). The login is shared with the owner out of band.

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

### Terminal harness plan

Owner wants the terminal harness built on the CachyOS laptop, then run on the Mac with a Kali VM. Plan and order of work are in `docs/TERMINAL-HARNESS.md`. The Mac session cannot reach the CachyOS laptop (no ssh key), so the next session there starts from that file.

### H1 of the terminal harness (done)

`annex-code "task"` (bin of `packages/core`, source `src/code.ts`) runs the agent in a worktree, asks before commands off the allowlist (once, always for that program, or no), shows the diff, and lets you apply, revise, reject or keep. Plain lines only. Tool argument aliases (`new_text` for `content` and so on) live in `tools.ts` `normalizeArgs`. `sandbox.ts` gained `commitSandbox` and `applySandbox`. Dev happens on the CachyOS laptop (`~/Projects/agent-platform`); the Mac pushes there over ssh. Next: H2 (`annex init`, `doctor`, sessions).

### annex code from another machine (done)

Core options `repo`, `model`, `skill`, `interactive`, `review` on `POST /api/tasks`; approval events and `POST /api/tasks/:id/approvals/:aid`; `POST /api/tasks/:id/apply`; `GET /api/repos`. CLI: `annex code`, `repos`, `apply`, `reject`. See `docs/REMOTE-CODE.md`. Worktrees now live in `~/.annex/sandboxes`.

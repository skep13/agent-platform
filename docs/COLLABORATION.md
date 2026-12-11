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

### 2026-12-11 · drew-codes-things · M1: diff and apply, containers, safety, GitHub, queue, setup

On `m1-complete-cteno`, from `cteno-parity`. Draft PR #16 is only for CI;
do not merge it.

- `cteno diff` and apply modes (`merge`, `ff`, `patch`, `--target`) extend
  `applySandbox`/`diffSandbox`, the path chats and `cteno code` already use;
  the default merge is unchanged.
- Containers (`containers.ts`, `tasks.container`): an optional Docker or
  Podman runner per coding job. For unattended commands your sandbox
  (sandbox-exec, bubblewrap) always wins; a container is used only where there
  is none, and `git` is refused there. Smoke test behind `CTENO_CONTAINER_SMOKE`
  in CI.
- Safety (`safety.ts`, `actions.ts`): tiers per tool call, a `tier` option per
  task, network or publish commands asked every time, approvals also through
  Discord or Telegram for jobs nobody is at, `cteno log` and
  `GET /api/tasks/:id/actions` (append-only JSONL), stop removes containers.
- GitHub (`github.ts`, `tasks.github`): `cteno pr`, `cteno checks`,
  `cteno reviews`; REST with a token from the environment or `gh`, passed to
  git as a header for an https remote only.
- Queue (`queue.ts`, `tasks.queue`): slots per worker model, priorities,
  place and estimated wait on waiting tasks, `cteno queue`, `cteno cancel`,
  waiting tasks survive a restart. The start time is `task.started`, not a new
  event, so existing event sequences are unchanged.
- `cteno setup` (`packages/cli/src/tunnel.ts`, docs/REMOTE.md): refuses
  unless token auth is on and the caller holds the owner token; `--quick`
  try-out tunnel with a warning; `--tunnel` writes the ingress config and
  prints the Cloudflare account steps, never runs them; `--service` installs
  through the `cteno install` paths (a few install.ts helpers are now
  exported). Tested with a fake cloudflared.
- Chats (`chat-service.ts`, `chat.ts`) no longer remember "always" for a
  network or publish command, the same rule as jobs.
- Changed in your code only where a feature needed it: `agent.ts` sends calls
  to tools a job was not offered through `onStep`; `tools.ts` picks one runner
  (sandbox, container or host); `core.test.ts` expects the new `tasks` keys.
- Not done: GitHub, the queue and the tunnel are tested against fakes only;
  no real tunnel was opened.
  `jail.test.ts` (2) and `skill-store.test.ts` (2) already failed on Linux on
  6d49ab8 and still do.

### 2026-12-11 · Claude · Web access for jobs; Linux sandbox

- A job can now search and read pages without anyone to ask: `web: { search,
  sites }` on the job (`web-policy.ts`). `"*"` allows any public site. Home, lab
  and Tailscale addresses are refused even then, including names that resolve
  to them; a later DNS change could still slip through between check and fetch.
- `jail.ts` uses bubblewrap on Linux: no network, writes only in the job folder
  and a scratch folder, `.git` read-only, secret folders hidden, `/run` empty,
  its own processes. Tried as root and as a normal user on Alpine (container
  117). The GitHub Ubuntu runner has no bubblewrap, so CI still takes the
  "no sandbox" path there.
- Tests get 30 s each on Windows (`vitest.config.mjs`).

### 2026-12-11 · Claude · Closing the gap with Hermes and OpenClaw

- `web_search` (`tools-extra.ts`): DuckDuckGo's HTML page, or SearXNG with
  `CTENO_SEARCH_URL`. Asks the owner first; read-only, so plan mode has it.
- `owner-tools.ts`: `forget`, `schedule_job`, `list_jobs`, `cancel_job`. Only
  chats the owner is in get them (`ownerTools` in ChatService), never
  scheduled jobs or Telegram. A full-access job needs the owner's yes.
- Webhook jobs (`every: "hook"`, `POST /api/hooks/:id/:secret`): the body
  reaches the job marked as outside data. Secrets compare in constant time.
- `cteno doctor` (`GET /api/doctor`) and `cteno import hermes`
  (`import-hermes.ts`): memories to notes, the owner's own skills to pending,
  Hermes' bundled skills skipped by `.bundled_manifest`, cron jobs listed only.
- Tried against Qwen4 on lab3: it searched, read the page, remembered and
  forgot a note, and set up a weekly job, each from a plain request.
- Not done: Slack, browser control, secret handles, Linux sandbox.

### 2026-12-11 · Claude · Renamed to Cteno; sandbox and skills store

- The product is Cteno now (DECISIONS.md). `~/.annex` and ANNEX_* settings
  carry over on first start (`packages/core/src/legacy.ts`); the move script
  retires the old `com.annex.core` service. Icon: a red comb jelly.
- Unattended commands and store checks run in a macOS sandbox
  (`packages/core/src/jail.ts`): no network, no writes outside the job folder,
  no reading secret folders. Without it (Linux, Windows) they are refused.
- Skills store with 104 entries; a decision is refused if the entry changed
  since it was read, and an install will not replace a different skill unasked.
- Not done: the desktop app was not rebuilt; `cteno uninstall` does not remove
  a service installed under the old name.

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

### 2026-12-10 · Claude · Plan and roadmap brought up to date

- ROADMAP.md now starts with what is built and what is not; PLAN.md records the
  unattended access levels, the missing containers, the `agent` account and
  Qwen4 as the only model for now. The name was Annex again at the time (see DECISIONS.md).

### 2026-12-09 · Claude · `cteno install` and `cteno uninstall`

- Added `cteno install`, `cteno install --print` and `cteno uninstall` in
  `packages/cli/src/install.ts`, wired into the existing CLI. Linux gets a
  systemd user unit, macOS a LaunchAgent, Windows a "not supported yet" message
  with the manual command. Details and the API-key env file: [SERVICE.md](SERVICE.md).
- This is a per-user service, a step towards the M1 item. That item asks for
  the service to run under its own account, which is not done, so the M1 line
  in ROADMAP.md should not be ticked yet (not edited here).
- It runs the existing core from `packages/core`, so config and data directory
  lookup are unchanged. No secrets are written. systemctl and launchctl go
  through an injectable runner; tests use a fake.
- Left: a dedicated account, Windows, `cteno setup`. Only `--print` was run on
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
  allowlist; `cteno diff <id>` and applying or merging an approved branch;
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
- Restyled `docs/app-preview.html` to the Cteno look: dark matte, blue accent,
  Extension icon, no "roomofais" label. See DECISIONS.md for why.
- Found that the earlier walkthrough used a red "A" tile and rust-red accents,
  which clashed with the decisions. It was written by another assistant before
  these decisions were written down.
- Open: Global vs Cteno Network naming; replacing internal handles in the
  Models list; nothing here is wired to the real API yet (sample data only).

### Terminal harness plan

Owner wants the terminal harness built on the CachyOS laptop, then run on the Mac with a Kali VM. Plan and order of work are in `docs/TERMINAL-HARNESS.md`. The Mac session cannot reach the CachyOS laptop (no ssh key), so the next session there starts from that file.

### H1 of the terminal harness (done)

`cteno-code "task"` (bin of `packages/core`, source `src/code.ts`) runs the agent in a worktree, asks before commands off the allowlist (once, always for that program, or no), shows the diff, and lets you apply, revise, reject or keep. Plain lines only. Tool argument aliases (`new_text` for `content` and so on) live in `tools.ts` `normalizeArgs`. `sandbox.ts` gained `commitSandbox` and `applySandbox`. Dev happens on the CachyOS laptop (`~/Projects/agent-platform`); the Mac pushes there over ssh. Next: H2 (`cteno init`, `doctor`, sessions).

### cteno code from another machine (done)

Core options `repo`, `model`, `skill`, `interactive`, `review` on `POST /api/tasks`; approval events and `POST /api/tasks/:id/approvals/:aid`; `POST /api/tasks/:id/apply`; `GET /api/repos`. CLI: `cteno code`, `repos`, `apply`, `reject`. See `docs/REMOTE-CODE.md`. Worktrees now live in `~/.cteno/sandboxes`.

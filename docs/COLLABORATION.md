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

### 2026-12-12 · drew-codes-things · M1 review fixes

On `m1-complete-cteno`, one commit per finding of a review of 629e0b6, each
with a test that failed before it.

- A container job could rewrite `.git` (gitdir, `core.fsmonitor`, hooks) and
  run code on the host the next time the service ran git there. `.git` is now
  mounted read-only at `/work/.git`, and the git calls M1 adds run with
  `-c core.hooksPath=/dev/null -c core.fsmonitor=false` through one helper,
  `git-hardening.ts` (`hardenedGit`). In your `sandbox.ts` only `git()` uses
  it, and the diff gained `--no-ext-diff`; the `security-followups` branch
  hardens the rest.
- `annex reviews` shows the comments first and sends nothing until the owner
  says yes; only comments from OWNER or COLLABORATOR are offered, and the yes
  is bound to a hash of each comment as shown (an edit since means 409).
- The GitHub token goes only to github.com or the `apiUrl` host; any other
  push remote is refused with a message.
- `annex setup --tunnel` asks for (or takes) the host name and adds it to
  `server.allowedHosts` through `POST /api/server/allowed-hosts` (owner,
  direct loopback, no forwarding headers; exclusive temp file, a symlinked
  config.yaml is refused), showing the change; `--quick` is gone.
- Commands nobody watches (coding jobs and chats) run in the container when
  one is configured, else in your sandbox, else are refused. This reverses
  "the sandbox before a container" in `runnerFor` (tools.ts) and its test;
  git still runs in the sandbox, since it cannot run in the container.
- The command classifier looks through `env`, `xargs`, `sudo`, `nice`,
  `timeout`, `nohup`, `command`, `exec` and `sh -c`/`bash -c`, and past a
  program's own options (`npm -w pkg publish`, `cargo +nightly publish`,
  `git -C . push`); runner targets named publish, deploy, release, upload or
  push ask every time; "always" for a wrapper or a package or git tool is
  stored for the whole command, never the program.
- Only the owner token opens pull requests, pushes, sends review comments and
  answers publish questions.
- Smaller ones: phone questions stop once answered elsewhere and say
  "Already answered."; the log names the paired person who answered; queue
  aging (`tasks.queue.agingMinutes`, default 30) and an estimate from elapsed
  time without approval waits; `annex diff` uses a copy of the index;
  this core's leftover containers (label `annex.instance`, id in
  `instance-id` in the data directory) are removed at start-up when
  containers are on; clearer
  `annex code` message without a terminal; `annex apply --mode patch` is byte
  exact.

Decisions for Jacob (each is easy to change):

- Every paired Telegram chat can approve a job's command outside the
  allowed list, not only one (publish questions go to the owner's chat only,
  see below).
- Without a terminal, commands outside the allowed list are refused at once,
  but network or publish commands wait up to 10 minutes for an answer on the
  web page or by phone.
- In an unattended chat at the "full" tier, publish commands are approved
  without asking.
- The queue ages waiting jobs up a priority after `agingMinutes` instead of
  keeping strict priority; set it to 0 for strict priority.
- For container jobs, git still runs on the host (with the hardened flags and
  a read-only `.git` in the container), not in the container.
- Owner-only routes: opening a pull request, pushing, sending review comments
  and answering publish questions refuse named tokens. This is a tightening;
  relax it in `server.ts` (`heldByOwner`) if named tokens should keep them.
- Phones follow the same rule: a publish question goes only to the owner's
  Telegram chat, taken to be the earliest paired chat still paired (Discord
  already counts only the owner's account). Relax it in `tasks.ts`
  (`askRemote`, the `ownerOnly` argument), or pick the owner another way.

### 2026-12-11 · Claude · Back to Annex; desktop app; a browser the agent drives

- The name and look are Annex again, to match main: the Extension icon, the
  blue accent and the block-letter ANNEX (DECISIONS.md). The branches had
  called it Cteno with a red comb jelly for a day. A setup made under that name
  moves back on first start (`packages/core/src/legacy.ts`): `~/.cteno` to
  `~/.annex`, CTENO_* read as ANNEX_*. Branches built on the Cteno names (#15,
  #16) need the same rename when they are next merged.
- Desktop app (`apps/desktop`): signs in with the owner token (passed in the
  address fragment, dropped by the page at once), stays in the menu bar when
  closed, Cmd+Shift+Space shows or hides it, notifications when an answer is
  ready, an approval is asked or the agent needs you in its browser.
- Tool steps show an icon and what they are doing, live (`step_start` event,
  `apps/web/src/tool-look.tsx`).
- `browser_open/read/click/type/scroll/ask_owner` (`browser.ts`,
  `browser-tools.ts`): Chrome without a window, one tab per chat, each new site
  approved once, password, code and card fields refused. The chat shows the
  page live; the owner can take over to sign in and hand it back.
- Tried with Qwen4: it opened a page and followed a link while the view
  followed; a click in the live view moved the real page.

### 2026-12-11 · drew-codes-things · M1: diff and apply, containers, safety, GitHub, queue, setup

On `m1-complete-cteno` (the branch keeps its name; everything in it uses the
Annex names again), merged with `cteno-parity` up to 962de6b. Draft PR #16 is
only for CI; do not merge it.

- `annex diff` and apply modes (`merge`, `ff`, `patch`, `--target`) extend
  `applySandbox`/`diffSandbox`, the path chats and `annex code` already use;
  the default merge is unchanged.
- Containers (`containers.ts`, `tasks.container`): an optional Docker or
  Podman runner per coding job. For unattended commands your sandbox
  (sandbox-exec, bubblewrap) always wins; a container is used only where there
  is none, and `git` is refused there. Smoke test behind `ANNEX_CONTAINER_SMOKE`
  in CI.
- Safety (`safety.ts`, `actions.ts`): tiers per tool call, a `tier` option per
  task, network or publish commands asked every time, approvals also through
  Discord or Telegram for jobs nobody is at, `annex log` and
  `GET /api/tasks/:id/actions` (append-only JSONL), stop removes containers.
- GitHub (`github.ts`, `tasks.github`): `annex pr`, `annex checks`,
  `annex reviews`; REST with a token from the environment or `gh`, passed to
  git as a header for an https remote only.
- Queue (`queue.ts`, `tasks.queue`): slots per worker model, priorities,
  place and estimated wait on waiting tasks, `annex queue`, `annex cancel`,
  waiting tasks survive a restart. The start time is `task.started`, not a new
  event, so existing event sequences are unchanged.
- `annex setup` (`packages/cli/src/tunnel.ts`, docs/REMOTE.md): refuses
  unless token auth is on and the caller holds the owner token; `--quick`
  try-out tunnel with a warning; `--tunnel` writes the ingress config and
  prints the Cloudflare account steps, never runs them; `--service` installs
  through the `annex install` paths (a few install.ts helpers are now
  exported). Tested with a fake cloudflared.
- Chats (`chat-service.ts`, `chat.ts`) no longer remember "always" for a
  network or publish command, the same rule as jobs. Your "job setup is asked
  every time" rule (`rememberable`) and this one are now one check in both
  chat paths, so neither is remembered and `annex chat` offers only yes once
  or no for them.
- Changed in your code only where a feature needed it: `agent.ts` sends calls
  to tools a job was not offered through `onStep`; `tools.ts` picks one runner
  (sandbox, container or host); `core.test.ts` expects the new `tasks` keys.
- Not done: GitHub, the queue and the tunnel are tested against fakes only;
  no real tunnel was opened.
  `jail.test.ts` (2) and `skill-store.test.ts` (2), which failed on Linux on
  6d49ab8, pass on this branch after 962de6b.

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
  `ANNEX_SEARCH_URL`. Asks the owner first; read-only, so plan mode has it.
- `owner-tools.ts`: `forget`, `schedule_job`, `list_jobs`, `cancel_job`. Only
  chats the owner is in get them (`ownerTools` in ChatService), never
  scheduled jobs or Telegram. A full-access job needs the owner's yes.
- Webhook jobs (`every: "hook"`, `POST /api/hooks/:id/:secret`): the body
  reaches the job marked as outside data. Secrets compare in constant time.
- `annex doctor` (`GET /api/doctor`) and `annex import hermes`
  (`import-hermes.ts`): memories to notes, the owner's own skills to pending,
  Hermes' bundled skills skipped by `.bundled_manifest`, cron jobs listed only.
- Tried against Qwen4 on lab3: it searched, read the page, remembered and
  forgot a note, and set up a weekly job, each from a plain request.

### 2026-12-11 · Claude · Sandbox and skills store

- Unattended commands and store checks run in a sandbox
  (`packages/core/src/jail.ts`): no network, no writes outside the job folder,
  no reading secret folders. Without one they are refused.
- Skills store with 104 entries; a decision is refused if the entry changed
  since it was read, and an install will not replace a different skill unasked.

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
  Qwen4 as the only model for now. The name is Annex again (see DECISIONS.md).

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

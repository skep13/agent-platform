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

### 2026-12-11 · drew-codes-things · Combined fixes: own system account, Windows delegates, owner is not loopback, Discord chat, hub sync, desktop and macOS CI, credits

One branch, `annex-fixes-11dec`, with the open branches merged in order
(network-hub-sync, desktop-build, mac-move-script-ci, discord-complete,
windows-delegates, owner-not-loopback, the credits branch, service-own-account),
then merged onto `cteno-parity` as `annex-fixes-cteno` (the branch name is
from the day Annex was called Cteno; everything in it uses Annex names).
Squash at merge time.

- **Windows delegates:** `findOnPath` honours `PATHEXT` with an extensionless
  fallback. npm shims resolve to their target. Other `.cmd` and `.bat` files
  run through `cmd.exe /d /e:ON /v:OFF /s /c` with verbatim arguments and
  BatBadBut quoting. `.ps1` runs through `powershell -NoProfile -File`, by its
  full path under `SystemRoot`, and delegates get
  `NoDefaultCurrentDirectoryInExePath=1`. `shell: true` is never
  used. CR, LF and NUL in an argument throw. `PASS_ENV` gains the Windows
  variables. This replaces the "Left" note of the Windows CI fixes entry.
- **Owner is not loopback:** with `server.auth: "off"`, a request carrying
  `Forwarded`, `X-Forwarded-*`, `Via`, `X-Real-IP`, `CF-Connecting-IP` or
  `True-Client-IP` gets 403. A reverse proxy must send `X-Forwarded-For`. An unlisted folder in `POST /api/chats` needs the
  owner token and a direct local connection. API.md, SECURITY.md and README
  say so.
- **Discord chat:** the bot polls its direct-message channel with the owner
  (REST, no gateway), answers like Telegram (one chat at a time, `/new` and
  `/start`, a typing sign, no mentions), and keeps an access level in
  `discord.json` (`PUT /api/discord/access`, a choice in the panel). Only the
  saved user ID is answered. Approvals by reaction keep working while a chat
  turn waits. `start()` and `stop()` are wired into `main.ts`. Files are not
  handled, same as Telegram. The comment about a new chat on an access
  change is back, now on `rightsChanged`.
- **Credits (arty-credits):** checked main and the branches for code or ideas from Arty,
  ArtyCode, ArtyBox, ArtyEngine and starfire.ai. No code from any of them is
  in the repository, so no NOTICE is needed; the `Host` and `Origin` guard was
  written from the idea only. RELEVANT-IDEAS.md has two new rows (owner-only
  Discord chat, private settings file check) and the **Where** column names
  the file for ideas already built. The forwarded-request check in
  owner-not-loopback is part of the already credited "checks behind proxies"
  idea.
- **Own system account (Linux):** `annex install --system` is a root script;
  with `--print` it only shows what it would do and it never calls `sudo`
  itself. It makes an `annex` system account, the program in `/opt/annex`, a
  read-only config copy in `/var/lib/annex`, a root-only `/etc/annex/env`, a
  shared `/srv/annex-work` and a hardened unit, and leaves a copy of the owner
  token in `~/.config/annex/owner-token`, which the CLI reads for port 4400. `annex uninstall
  --system [--purge]` never deletes `/srv/annex-work`. macOS points to the
  move script; Windows is not supported yet. Tested without root (unit and
  script text, `sh -n`, `systemd-analyze verify`, a stubbed run), not yet on a
  real machine.
- **Review fixes:** git config and the token copy no longer run as root
  inside the `annex` home (git runs as `annex`; the token is read as `annex`,
  written as the owner, and a linked token is refused). Install marks what it
  made in `/etc/annex/.annex-install`, refuses an unmarked account or folder
  unless `--force`, never replaces a foreign `/opt/annex`, and `--purge` only
  removes marked things. The script checks for git 2.46 before trusting
  `/srv/annex-work/*`. The per-user `annex install` refuses while the system
  unit exists. Workflows get `permissions: contents: read`.
- **Open question, the shared folder:** the service can write `.git/config` and
  `.git/hooks` in `/srv/annex-work`, so git run there as the owner can run
  code the service wrote. Options: keep it and document it (done in
  SERVICE.md and SECURITY.md); make the folder service-only and have the
  owner fetch from it into their own clone with hooks off; or have the
  service work only in its own clones and hand back branches through a bare
  repository the owner pulls from.
- **Cteno and back:** merged over the Cteno rename and again over its
  undoing; the cteno-parity side kept in both. No own-account service was released
  under the Cteno name, so there is nothing to carry over for it;
  `annex install --system` only refuses a per-user `cteno.service` left from
  that day, since it takes the same port.
- **Second review fixes:** the root script refuses a config that is a link,
  not a regular file or inside `/srv/annex-work`, and reads it as the owner.
  The unit now lets the bubblewrap jail run: `RestrictNamespaces=user mnt pid
  net ipc uts cgroup`, `SystemCallFilter=@system-service @mount`, and no
  `RestrictSUIDSGID` (its filter makes `openat2` fail, which bubblewrap 0.12
  needs). Checked with `systemd-run --user` and the unit's settings:
  `bwrap --unshare-all` exits 0, and 1 with the old settings. Install also
  stops while the owner has a per-user service of either name. When `ComSpec` is not
  set, `.cmd` and `.bat` delegates run through `%SystemRoot%\System32\cmd.exe`.
- **Open question, the unit and bubblewrap:** the looser namespace, mount and
  SUID/SGID rules are there for the jail. If unattended commands should not
  run in the own-account service, put the three lines back and the jail
  refuses them instead.
- **network-hub-sync, desktop-build, mac-move-script-ci:** merged as pushed,
  no conflicts.
- Docs: ROADMAP M1, API.md, SECURITY.md, README and HARNESS-FEATURES.md match
  the above.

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
- Windows delegates were fixed afterwards (see the combined fixes entry above).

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

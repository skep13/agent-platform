# Hermes Agent teardown

Source: https://github.com/NousResearch/hermes-agent, looked at on 2026-12-09
(commit `06a58459`). **MIT licence, Copyright 2025 Nous Research**, with a note
that forks need their own Google OAuth client. We may copy and adapt code if we
keep their copyright and licence text with it (put copied files under a
`third_party/hermes/` notice, or a `NOTICE` entry). Our own code is Apache-2.0,
which can include MIT code.

This was a first pass: the READMEs, the TUI and gateway docs, directory
listings, one skill and one catalog entry. Nothing below says "I read that
module"; where it matters, read the file before copying.

## What it is

A large Python agent (about 500 files in `agent/`, 280 in `tools/`, 450 in
`gateway/`) with a TypeScript terminal UI, a web UI, a desktop app and a
plugin catalog. Its pitch: it **learns** (writes its own skills and memory),
**lives everywhere** (Telegram, Discord, Slack, WhatsApp, Signal, CLI from one
gateway), **runs anywhere** (local, Docker, SSH, Modal, Daytona, Vercel
sandboxes), **runs unattended** (cron), and **delegates** (sub-agents).

## The parts, and what to do with each

### 1. Terminal UI (`ui-tui/`) - the best candidate to take

- **React 19 + Ink** (TypeScript), about 660 files, 160 of them a forked Ink
  (`packages/hermes-ink`, 1.7 MB). It uses nanostores for state.
- **Architecture:** the UI owns only the screen. A gateway (Python) owns
  sessions, tools and model calls. They talk JSON-RPC and events over a
  WebSocket (it used to be stdio). That is the same shape as ours: our core
  is the gateway, `tether` is the client.
- **Components worth taking** (line counts are from the files):
  `markdown.tsx` (1171, renders markdown in the terminal),
  `streamingMarkdown.tsx` (166), `textInput.tsx` (1952, multiline editing,
  slash autocomplete, paste handling), `messageLine.tsx` (404),
  `prompts.tsx` (533, approval and clarify cards), `modelPicker.tsx` (920),
  `todoPanel.tsx` (97), `queuedMessages.tsx` (66, type while it works),
  `rewindBrowse.tsx` (176, step back through the session),
  `thinking.tsx` (1277), `skillsHub.tsx` and `pluginsHub.tsx` (a shop in the
  terminal), `theme.ts` (971, themes).
- **Cost of taking it:** it is wired to their gateway's RPC (sessions,
  reconnect journal, generations, authority epochs). That layer is heavy and
  we do not need most of it. The forked Ink is a maintenance burden.
- **Recommendation:** do not vendor the whole TUI. Take the components above
  one at a time, build on stock `ink`, and write a small adapter from our
  `/api/events` stream and task endpoints to the props they expect. Keep our
  plain mode (`--plain`) as the default; the Ink view is the "rich" mode, which
  is already our plan. Their i18n (31 files) and a11y approach are worth a
  look for the accessibility goal.

### 2. Plugin catalog (`plugin-catalog/`) - this is our tool shop design

About 2,900 files, one YAML per plugin: `name`, `title`, `repo`, **pinned
`sha`**, a long plain-language **disclosure** of what it does to your machine
and network, `maintainer`, **`tier`** (community, and others), `category`,
`requires_hermes`, `capabilities` (`provides_tools`, ...), screenshots. A
public git repo, added by pull request. That matches what we planned
(manifest, permissions, trust labels, git registry). **Take the shape**:
pin to a commit, a mandatory disclosure, tiers, `requires_tether`. Their
disclosure is prose; ours should also have machine-checked permissions that a
sandbox enforces, which they do not appear to require.

### 3. Skills (`skills/`, `optional-skills/`, `tools/skill_*`) - take the format

A skill is a folder with `SKILL.md`: YAML frontmatter (`name`, `description`,
`version`, `author`, `license`, `platforms`, `metadata.tags`,
`related_skills`) and a markdown body the agent reads when the situation fits.
About 300 skills (TDD, systematic debugging, code review, spikes, GitHub...).
It also has a skills hub, a guard, a linter, a lock file and a usage ledger,
and the agent can write skills itself (`skill_manager_tool`). **Take**: the
`SKILL.md` format (it follows the open agent-skills convention, so skills are
shared with other tools), loading by description, and, later, the
self-written skills with a review step. Many bundled skills are MIT and adapted
from obra/superpowers: reusable with attribution.

### 4. Memory and session search (`tools/memory_tool*`, `session_search_tool`)

Agent-curated memory with periodic nudges, plus full-text (FTS5) search over
past sessions with model summaries. **Take the idea** for our knowledge base:
SQLite FTS5, the agent writes notes, you can read and edit them. Read the
store code before copying.

### 5. Gateway and messaging (`gateway/`, `bots/`)

One process serves Telegram, Discord, Slack, WhatsApp and Signal, with delivery
tracking and authorisation. Large (450 files). **Defer**: it is the "Hermes-like"
half of our roadmap (M3). Learn from `delivery`, authz and the approval-over-chat
flow rather than copying it; ours would be a connector in TypeScript.

### 6. Cron (`cron/`, `tools/cronjob_tools.py`)

Natural-language schedules that deliver to any platform. **Take the idea**:
tasks on a schedule, results to a connector. Needs the gateway first.

### 7. Terminal backends (`terminal_backends/`)

Local, Docker, SSH, Modal, Daytona, Vercel, Singularity. Matches our "runners"
(local, `ssh:` for the Kali VM, container). **Read** the Docker and SSH ones
for how they handle files and cleanup before writing ours.

### 8. Approval and guardrails (`approval/`, `tools/approval*.py`, `tool_guardrails.py`)

We have a small version. Theirs has approval scopes, a "yolo" mode, URL policy
for the browser, and credential guards. **Read** for the edge cases, copy none
yet.

### 9. Context, compression, providers (`agent/`)

Provider adapters (Anthropic, Codex, Ollama), credential handling, fallback and
error policy, conversation compression, trajectory compression for training.
**Read** the compression and fallback logic against our `context.ts` and the
provider work in progress. Their subscription and credential handling is the
thing to study for connecting subscriptions properly.

### 10. Subagents, ACP, evals, browser, computer use

`delegate_task_tool` (parallel isolated sub-agents), `acp_adapter` (the
Agent Client Protocol, which is what T3 Code needs), `evals/` (343 files),
browser and computer-use tools. **Later**: ACP and evals are worth checking
when we get there.

## What not to take

- The Nous Portal and billing code, and anything tied to their accounts.
- The Google OAuth "Connect with Gemini" client (the licence says not to
  reuse it).
- Wholesale Python. Our stack is TypeScript; port ideas, not files, except
  `SKILL.md` content and the TUI components.

## Suggested order

1. **UI:** bring in `markdown`, `streamingMarkdown`, `textInput`, `messageLine`,
   `prompts` and `todoPanel` as the rich view of `tether chat`, on stock Ink.
2. **Skills:** support `SKILL.md` folders (our own plus Hermes's MIT ones).
3. **Registry:** write our catalog format from their shape, with enforced
   permissions.
4. **Memory:** FTS5 knowledge base, after reading theirs.
5. **Gateway, cron, delegation:** the M3 half.

A copy of the repository was cloned to the session scratch folder
(`hermes-src/repo`) and is not part of this repo.

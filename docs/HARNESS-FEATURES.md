# Annex terminal harness: features and how it works

Companion to `docs/TERMINAL-HARNESS.md` (build order). This file says what the
product does and how each part behaves. Decisions from the owner:

- **One fits all.** Not a coding tool with extras. One harness, with
  **packs** (coding, security, research, writing, ops) that add tools,
  knowledge and defaults. The audience is AI developers, homelabbers and the
  local-AI community first, then companies.
- **Plain first, rich on top.** A line-based mode that works everywhere;
  a fuller interface is an optional view of the same session.
- **Open shop with trust labels.** Anyone can publish; labels and sandboxing
  carry the safety.
- **Local first.** Local models are the main path. Subscriptions and APIs can
  be connected and used **at the same time** as local models.

## 1. Features

### Core loop
1. Chat with an agent in any folder (`annex`, or `annex code` for a repo).
2. Agent plans, calls tools, shows each step and result, and asks when it needs approval.
3. File changes land on a branch in a separate worktree; you review a diff, then apply, revise or reject.
4. Sessions are saved. Resume, branch from an earlier point, or rewind.
5. Interrupt at any moment; the agent stops cleanly and nothing is half-written.
6. Background jobs: hand a task off, come back later, see what it did.

### Models
7. **Auto-discovery.** On start it finds Ollama, llama.cpp server, LM Studio, vLLM and GGUF files in common folders, and lists what is downloaded and what can run on this machine.
8. **Connect providers.** API keys (OpenAI-compatible, Anthropic, OpenRouter) and, where a provider officially allows its subscription to be used by other apps, a sign-in. Where it does not, only API keys; we will not route around a provider's terms.
9. **Mixed use.** Local and cloud models run side by side. A session has *roles*: main model, fast model (summaries, routing), reviewer, embedder. Each role can be local or cloud, and can be changed mid-session with `/model`.
10. **Routing rules.** "Private files only go to local models", "use cloud for hard tasks, local for the rest", "fall back to local when the cloud is down or over budget". Rules are visible and editable.
11. **Model profiles.** Per-model settings for context size, tool-call style and sampling. Abliterated and small models are first-class; tool-call ladder: native calls, JSON in text, grammar-constrained output.
12. `annex model test` scores tool use on a fixed task set so users can compare models honestly.
13. Cost and usage shown per session; spend limits for cloud roles.

### Safety (policy in the harness, never in the prompt)
14. Path confinement, command allowlist, no shell, minimal environment (built).
15. **Approval tiers** for anything else: once, this session, this project, never. Defaults are cautious and settings are one page.
16. **Scope files** for network and security work: in-scope hosts and networks, enforced by the tool layer.
17. **Audit log** of every tool call, approval and file change, readable in the terminal.
18. **Runners:** `local`, `ssh:<host>` (the Kali VM), `container:<image>`. Some tools can only run on some runners.

### Knowledge
19. **Knowledge base** of markdown notes, global and per project, editable by hand, searched with full-text and optional embeddings.
20. The agent can search, read and add notes; added notes are shown to you and can be reverted.
21. Reads `AGENTS.md` / `CLAUDE.md` and project docs automatically.
22. **Knowledge packs** (cheat sheets, language docs, tool guides) install from the shop.
23. Import: a folder, a git repo or a URL list becomes searchable notes.

### Packs
24. A pack is a bundle: tools, knowledge, default instructions and approval presets. Examples: *coding*, *security (Kali)*, *research*, *homelab ops*, *writing*.
25. Several packs can be on at once. `annex packs` lists what is active.

### Tool shop
26. `annex tools search | install | remove | update | info`, and a Tools page in the app.
27. Every tool page shows what it does, who made it, its permissions, its version and its trust label (**official**, **reviewed**, **community**).
28. Tools run sandboxed with only the permissions they declared. Updates that widen permissions ask again.
29. Tools are MCP servers, so existing MCP servers can be added directly.
30. Publishing: a pull request with a manifest to the public registry; `annex tools new` makes a starter and `annex tools test` checks it.

### Ease of use and accessibility
31. `annex init` finds models, picks sensible defaults and asks only what it must.
32. `annex doctor` explains problems in plain words and how to fix them.
33. `--plain` mode: one event per line, no colour dependence, no animation, usable with a screen reader and over slow ssh. Automatic when output is not a terminal or `NO_COLOR` is set.
34. Rich view: panels for plan, tools and live diff. Same session, same commands.
35. Everything has a keyboard path; every prompt can be answered with one key.
36. Messages read well aloud: plain words, the action first.

### Connected to the rest of Annex
37. Same core as the app: tasks started in the terminal show in the app and the reverse.
38. Mobile access through the app, and T3 Code through an `annex acp` command later.

## 2. How it works

**Starting.** `annex` in a folder. First run: `init` scans for models, shows what it found ("Ollama: 3 models; llama.cpp: not running; Anthropic key: not set"), picks a main and a fast model, and writes `~/.annex/config`.

**A turn.** You type a task. The harness builds the prompt from your instructions, project docs, relevant knowledge-base notes and the conversation. The main model replies with text and tool calls. Each call goes through the policy layer (confinement, allowlist, scope, approvals) before it runs, on the chosen runner. Results go back to the model. This repeats until the model says it is done, or hits the turn or time limit.

**Changes.** Writes happen in a worktree on `annex/<id>`. At the end you see the file list and diff. `apply` merges the branch into your checkout; `revise` sends your note to the same worktree; `reject` deletes it.

**Local and cloud together.** Each role resolves through the routing rules to a provider. A single session can run its main model on a cloud API while a local model does summaries, or the other way round. Private-file rules are checked before any text leaves the machine, and the status line always shows which model handled each step.

**Subscriptions.** Supported only through routes the provider officially offers for third-party apps. Otherwise, API key. This is a legal and account-safety line, not a technical limit; each provider is checked before it is added.

**Knowledge.** Notes are files. An index (SQLite) is built from them and rebuilt on change. Before a turn the harness searches the notes for the task and adds the best few; the model can also call `kb_search`. Nothing is sent anywhere except to the model you chose for that role.

**Security work.** The security pack installs the Kali runner and tool guides. You write a scope file; the agent can then run scoped tools on the `kali` runner. Out-of-scope targets are refused by the tool layer. Each engagement gets its own log.

**Tool shop.** Install downloads the manifest and code, shows permissions, pins the hash, and registers the tool as an MCP server. At run time the sandbox gives it only what it declared (paths, hosts, commands). Nothing runs at install time.

**Plain and rich views.** The session emits a stream of events (message, tool call, result, approval, diff). Plain mode prints them as lines. The rich view draws the same events as panels. They never differ in what is possible.

## 3. First release (v0.1) cut

In: core loop, approvals, branch review, auto-discovery, connect API keys, model roles and routing, model profiles, `init` and `doctor`, plain mode, knowledge base with notes and search, coding pack, tool manifest and sandboxed install of a few official tools.

Next (v0.2): Kali runner and scope files, security pack, rich view, subscription sign-in where allowed, public registry and Tools page in the app.

Later: knowledge packs, publishing tools, `annex acp`, more packs.

## 4. Still open

- Provider list for subscription sign-in (needs a check of each provider's terms).
- Embeddings: local model by default, or optional only.
- Sandbox on macOS for community tools (container vs `sandbox-exec`).
- Registry: hosted by us, or only a git repo.

## The agent loop

One loop (`packages/agents/src/agent.ts`) runs chats, coding jobs, `annex-chat` and `annex-code`. Its rules are in
`harness.ts`, apart from the plumbing, so each can be tested alone.

- **Failures.** Dropped connections, 408, 425, 429 and 5xx are tried again after 1, 4 and 12 s, or as long as the
  server asks up to a minute. Refusals and spending limits are not. Chats keep the work done before a failure.
- **Half replies.** An empty reply is asked for again, up to twice. One cut off at the length limit is continued with
  more room. Tool calls a server leaves in the text (`<tool_call>`, `<function=…>`) are still run.
- **Circles.** The same call with the same result gets a warning the third time and ends the work the fifth. A changed
  file starts the count again. Out of steps or stuck, the model gets one last message to say where things stand.
- **Checks.** The harness records which test, lint or build command ran after the last change to code. That is what
  the owner and the reviewer see. Asking a tool for its help or version is no check, a check that failed counts until
  it passes, and when something else ran after a check that may have changed the code, the line says it is not known.
  A model that finishes with none, or a failing one, is sent back once.
- **Room.** Near the context limit, old tool output goes first, then older turns are summarised. The request and the
  to-do list are carried over word for word. One result can take at most a quarter of the context.
- **Explore.** `explore` answers one question with a read-only conversation of its own on the same model, under the same
  spending and data rules. It can list, search and read, and nothing else.
- **Messages the harness adds** start with `[From the harness, not the owner]` and are left out of the chat view.

Annex's models have no tool calls of their own, so the hub gives them the same help in text: `[read]`, `[find]` and
`[edit]` blocks, one more try for an edit that does not fit, and a note when a version that was sent back returns
unchanged.

## Saved sessions

`annex-chat` saves each chat after every turn to `~/.annex/sessions/<id>.json` (owner-only file permissions): the conversation, the model, the mode, the todo list and where its working copy is.

- `annex-chat --continue` (or `-c`) reopens the newest chat for this repository.
- `annex-chat --resume <id>` reopens a particular one; `annex-chat --sessions` and `/sessions` list them.
- If you kept the branch, the working copy and its undo points come back. If it was applied, discarded or removed, you get a fresh working copy with the same conversation.
- `/clear` forgets the saved conversation. Sessions untouched for 60 days are deleted.
- Saved sessions can contain file contents you attached or the model read, so treat `~/.annex` like any other private folder.

## One agent, two front ends (chat API)

Chats live in the core (`packages/core/src/chat-service.ts`), so the terminal and the desktop app share
sessions, working copies, provider keys, MCP tools, to-do lists and approvals. A chat started in one shows
up in the other (`~/.annex/sessions`, same format as standalone `annex-chat`).

- `GET/POST /api/chats`, `GET/DELETE /api/chats/:id`
- `POST /api/chats/:id/messages` (202; the answer arrives on the event stream)
- `GET /api/chats/:id/events` (SSE; resume with `Last-Event-ID` or `?since=`)
- `POST /api/chats/:id/approvals/:aid {decision: once|always|deny}`
- `POST /api/chats/:id/{stop,mode,model,undo,apply,discard,compact,clear}`, `GET /api/chats/:id/diff`

Web page: the core's front page is a chat with drag-and-drop into the shared folder (`/api/files`); tasks are at `#tasks`.

Terminal client: `annex chat [--repo] [--model] [--plan] [--continue | --resume <id>]`, and `annex code` with
no request for the same session as a coding session. Leaving with changes not applied asks whether to apply
them to the folder, keep them on their branch for later, or discard them. Ctrl-C stops the turn; Ctrl-D leaves
and keeps the changes.

You can type while it works, here and in `annex-chat`: a message goes to the model before its next step, `/stop`
stops at once, and other commands wait until it has finished. Typing ahead never answers an approval question.
Editors that connect over ACP can't add to a running turn yet.

`annex` with no arguments chats about the current folder (owner, same machine only; the home folder and its
hidden folders are refused). In a git repository, edits happen in a copy until `/apply`; plan mode reads the real
folder, so uncommitted files are visible. A folder without git is read only.

## Memory, skills, scheduled jobs and Telegram (core)

All under `~/.annex` of the user the core runs as; owner-only API.

Settings files here are written whole or not at all. One that is damaged is moved to `<name>.unreadable` and named in
the log, never written over.

- Memory: `memory.md` (6,000 characters) and, for facts about the owner, `about-owner.md` (2,000), added to the
  prompt. `remember` adds a note of at most 300 characters; `replaces` takes out the older notes it makes out of date in
  the same write, and each must match exactly one note. A list that is nearly full says so in the tool's description. The
  owner's list is left out of chats a named token causes, and projects have no such list.
- Skills: `skills/<name>/SKILL.md`; names and descriptions are in the prompt, loaded with `use_skill`.
- Schedules: `schedules.json`, checked every 30 s, run on the shared folder. Access per job: `read` (default),
  `ask` (edits; other commands need a yes from a paired phone) or `full` (never asks). The folder is copied to
  `backups/` before a run that can edit. Unattended runs cannot save memory.
- Telegram: `telegram.json` (bot token, paired chats), long polling, pairing code approved in the app.
  One access level for all messages, same three choices.

- Past chats: `search_chats` ranks passages of saved chats by their rare words (`chat-search.ts`, in memory, nothing
  extra on disk). A result's reference, such as `mjk2f9a1#12`, opens the messages around it; with no words it lists
  the latest chats.
- Long chats: what a summary replaces is kept in the saved chat as `earlier` (`earlier.ts`), shown to the owner and
  searchable, and not sent to the model. `/clear` removes it.
- Skill proposals: `propose_skill` writes to `skills-pending/`; only an approval in the app puts one in use.
  `improve_skill` offers a change to one passage of a skill, with the reason. A proposal cannot be approved once its text
  or the skill has changed since it was read. `/learn [what]` asks for either.
- Second look (`second-look.ts`, off by default): `second-look.json`, changed in Settings, with `/second-look on|off` or
  `PUT /api/second-look`. See [HARNESS-COMPARISON.md](HARNESS-COMPARISON.md#a-second-look).
- Discord: `discord.json` (bot token, one user ID, access level). The bot polls its direct-message channel with
  the owner (REST, no gateway, no extra dependency) and answers like Telegram does: one chat at a time,
  `/new` or `/start` begins a fresh one, access `read` (default), `ask` or `full`, changed with
  `PUT /api/discord/access`. Only the configured user ID is answered; bots, other people and server channels are
  ignored. `ask` jobs send a direct message and wait for ✅ or ❌ (Discord first, else a paired Telegram phone).
  Files are not handled, same as Telegram.

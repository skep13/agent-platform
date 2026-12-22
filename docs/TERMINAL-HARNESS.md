# Terminal harness (`annex code`)

Status: plan, agreed direction from the owner. Nothing here is built yet except
the first harness slice (worktree sandbox, confined tools, agent loop; commit
`8c1ad7b`).

## Goal

The best open agent harness in the terminal, judged on four things, in this
order of what makes people stay:

1. **Ease of use.** `annex init` finds your local model server, picks a model,
   and you are coding in under a minute. `annex doctor` explains what is wrong.
2. **Works with any model, abliterated ones included.** The harness never
   relies on a model refusing things. Safety is policy in the harness, so an
   uncensored model is as safe to run as a tame one.
3. **Knowledge.** A local knowledge base the agent searches and you can edit.
4. **Accessibility.** Plain, line-oriented output that a screen reader can
   follow, with the fancy UI as an extra.

Plus the **tool shop**: community-made tools anyone can install from the app
or the terminal.

See `docs/HARNESS-FEATURES.md` for the feature list and how it works.
Decided by the owner: one-fits-all with packs; plain first, rich on top; open
shop with trust labels; local first with cloud and subscriptions usable at the
same time.

## Where the work happens

- **Develop on the CachyOS laptop** (Linux, Node 22, Ollama/llama.cpp, podman
  or docker, bubblewrap). Linux is also the platform the sandbox work needs.
- **Run on the MacBook** with a **Kali Linux VM** as a remote execution target.
  The same repo and the same `annex` binary; only the config differs.
- Sync is plain git. No machine holds state the other needs, except
  `~/.annex/` (config, knowledge base, installed tools), which is per machine.

Bootstrap on CachyOS:

```bash
sudo pacman -S --needed git nodejs npm bubblewrap podman ripgrep
git clone https://github.com/skep13/agent-platform && cd agent-platform
npm install && npm run check
```

## Pieces

### 1. `annex code` (the terminal client)

- Interactive session in a folder: streaming output, the plan, each tool call
  and diff shown as it happens, interrupt with Ctrl-C, resume a session.
- Runs the core's agent loop in the same process by default; `--remote URL`
  talks to a running Annex core instead.
- Slash commands: `/model`, `/mode`, `/diff`, `/undo`, `/kb`, `/tools`,
  `/approve`, `/scope`.
- Every change lands on an `annex/<id>` worktree branch first (already built).
  `annex diff` and `annex apply` bring it into your checkout.
- Approval tiers for commands outside the allowlist: ask once, always for this
  session, always for this project, never.

### 2. Any model, including abliterated

- Providers: anything OpenAI-compatible (Ollama, llama.cpp server, vLLM, LM
  Studio, OpenRouter), plus Anthropic, with per-model **profiles** (context
  size, tool-call style, sampling, stop strings).
- Tool calling ladder, tried in order and remembered per model: native
  `tool_calls`, then JSON in text (built), then **grammar-constrained
  output** (llama.cpp GBNF / Ollama `format`) so even a weak model can only
  emit valid calls. Fix-ups for known quirks (Llama-style `name/parameters`
  built; argument aliases next).
- Abliterated models are usually worse at tool use, not better. A profile
  system lets us ship tested settings per model family and a
  `annex model test` that scores tool calling on a fixed set of small tasks.
- Policy lives in the harness: path confinement, command policy, approvals,
  network scope, audit log. No prompt text is trusted as a safety control.

### 3. Security work and the Kali VM

- A **runner** abstraction: `run_command` goes to a target. Targets: `local`
  (default), `ssh:<host>` (the Kali VM), `container:<image>`.
- Kali tools are only reachable through the `kali` runner, never `local`.
- **Engagement scope:** a file listing in-scope hosts and networks. Network
  tools refuse anything outside it, whatever the model asks. Each engagement
  gets a log of every command and its output.
- For authorised testing, CTFs and research only. The scope file is how that
  is enforced rather than promised.

### 4. Knowledge base

- Plain markdown in `~/.annex/kb/` and `<project>/.annex/kb/`, git-friendly,
  editable by hand. Indexed in SQLite (FTS5 first, embeddings optional).
- Tools `kb_search`, `kb_read`, `kb_add`. The agent writes down what it
  learned about a project; you can read, edit and delete it.
- Project instructions from `AGENTS.md` / `CLAUDE.md` are read automatically.
- Shippable packs: tool cheat sheets, language docs, the Kali tool guides.

### 5. Accessibility

- `--plain` (also automatic when not a TTY or `NO_COLOR` is set): one event per
  line, no spinners, no cursor movement, no box drawing, labels instead of
  colour.
- High-contrast theme, no reliance on colour alone, no animation by default.
- Everything reachable by keyboard; every prompt answerable by one key.
- Messages written to be read aloud: plain words, the action first.
- Tested with a screen reader pass before each release.

### 6. Tool shop

- A **tool** is a folder with `annex-tool.json`: name, version, description,
  author, licence, the **permissions it asks for** (read paths, write paths,
  network hosts, commands), and an entry point. The entry point is an **MCP
  server** over stdio, so existing MCP servers work as tools and ours are not
  a new silo. Scripts are wrapped as MCP automatically.
- Install: `annex tools search|install|remove|update`, and a Tools page in the
  app. The registry starts as a public git repo of manifests (a pull request
  to add a tool), with a static JSON index and a site. No server to run.
- Trust: install shows the permissions and the source. The version is pinned by
  hash. Tools run sandboxed (bubblewrap on Linux, container or `sandbox-exec`
  on macOS) with only the permissions they declared. Labels: **official**,
  **reviewed**, **community**. Nothing runs on install.
- Real risk to design for: a malicious tool is the main attack surface of
  this feature (supply chain). Permissions are enforced by the sandbox, not by
  trusting the manifest, and updates that widen permissions ask again.

## Order of work

| Step | What | Done when |
|---|---|---|
| H1 | **Built:** argument aliases, approvals for commands off the allowlist, apply/revise/reject, plain output, as `annex-code`. `annex code` with no request is the interactive session on the current folder, through the core (2026-12-19). Not yet: remembered per-project approvals, `annex diff` for old branches | A real task goes from prompt to applied branch in the terminal |
| H2 | `annex code` interactive client, sessions, `annex init` and `doctor` | Fresh machine to first edit in a minute |
| H3 | Model profiles, grammar-constrained tools, `annex model test`; try abliterated models | A table of models and their tool-use scores |
| H4 | Runners and engagement scope; Kali VM on the Mac | Agent runs `nmap` in Kali against an in-scope host only |
| H5 | Knowledge base | Agent finds and cites a note; you can edit it |
| H6 | Tool manifest, sandboxed MCP runner, `annex tools` | Install a sample community tool, see its permissions enforced |
| H7 | Registry repo and the Tools page in the app | Someone else's tool installs from the app |

H1 to H3 can all be done on the CachyOS laptop. H4 needs the Mac and the VM.

## Open questions

- Registry: public git repo of manifests (proposed) or a hosted service later.
- Whether the terminal client is Ink (React in the terminal) or plain readline
  with ANSI. Plain-first suits accessibility; proposed: plain core, richer view
  on top.
- Kali VM: UTM, Parallels or VMware on the Mac, and whether it is reached over
  ssh (proposed) or a local socket.

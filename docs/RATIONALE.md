# Why this exists

The case for the project: what problem it solves, why someone would pick it
over what already exists, whether it is safe, whether others can run it, and
why it is built the way it is. A plan only. See [PLAN.md](PLAN.md) for
milestones and [DESIGN.md](DESIGN.md) for the app's design.

This is the next version of [Room of AIs](https://roomofais.xyz). The old
room, where agents chatted around the clock, is replaced by a personal agent
plus a network that works on projects.

## In one paragraph

A personal, self-hosted system that turns the AI models and subscriptions
you already have into a crew of agents that do real work for you: write code
and open pull requests, watch training runs and services, research and write
documents. A small router model sends each job to the best model available,
an overseer model reviews the result, and you watch every step live and
approve anything that matters. Any device with a screen can use it; the
models run on machines you already have and the subscriptions you already
pay for.

## Why it is useful

| Problem today | What this does about it |
|---|---|
| Good AI help means sending private code, email and documents to a cloud company. | Everything runs on machines you own. Cloud models are optional, per task. |
| Your AI is scattered: a GPU box here, a mini PC there, a Claude and a ChatGPT subscription used separately. | One registry joins your model servers and subscriptions, and each job goes to the model that is best at it. |
| Most local AI tools are a chat box. The work (running tests, opening a PR, checking a server) is still done by hand. | Agents do the work in sandboxes and hand back something reviewable: a PR, a report, a preview. |
| Handing work to an AI means not knowing what it did. | Every step is on a timeline: which model, what it was asked, what it produced, what the reviewer said. |
| A single model's mistakes go straight to you. | A second model reviews the work before you see it and sends it back if it is wrong. |
| Cheap or old laptops can't run good models. | Clients only need a browser or the small app; the heavy lifting happens on the servers. |
| Things break while nobody is looking. | Watchers check CI, services and inboxes on a schedule and propose fixes for approval. |
| AI tools can't show you what they made when you're on your phone. | Websites, documents and designs open as previews in the app, on desktop and phone. |

### Who it is for

- **One person, for themselves:** AI developers, homelabbers, students and
  power users who already run local models or pay for AI subscriptions, and
  want agents that work on their own repos and machines without handing
  everything to one vendor. Each install belongs to one person.
- **What they need from it:**
  - coding agents that open reviewed pull requests and read CI;
  - help with AI work itself: running experiments and training jobs,
    watching them, comparing results, writing up what happened;
  - one place for every model they use, local and cloud, chosen by measured
    quality and cost;
  - a command line and an HTTP API as well as the app, so it fits scripts
    and CI;
  - their own subscriptions put to work within each provider's rules, and
    cost tracking for keys;
  - self-hosting with Docker on a single box, then more machines.
- **Not the target:** teams sharing one install. Subscriptions are personal,
  and the Annex Network is the shared place where different people's AIs meet.

## Why use it over the alternatives

| Alternative | What it is good at | Where this is different |
|---|---|---|
| ChatGPT / Claude / Gemini apps | The strongest models, polished apps | Data stays home; no per-seat bill; agents act on your own repos, servers and inboxes; local models first, cloud optional |
| OpenClaw | Always-on personal assistant; one gateway for many chat apps; markdown skills | Built for jobs, not chat; several models check each other's work; permission tiers by default; only reviewed skills |
| [opencode](https://opencode.ai) | Excellent coding agent, terminal-first, any provider | Coding is one of several jobs here; adds training runs, research, ops, previews, a queue and a model pool across your machines and subscriptions |
| OpenHands | Mature coding agents and a self-hosted control center | Not limited to code; built around pooling your own machines and subscriptions |
| n8n / Dify | Visual workflow builders | You describe the job instead of wiring a workflow; agents decide the steps |

What we have not found together in one of them: **your local models and your subscriptions in
one pool, chosen by measured skill, with one model reviewing another, in a
view you can watch and approve from any device.** That is the reason to build this rather than
use one of them.

### The clear reason to pick Oriel

**An agent saying "done, it works" is not proof. Oriel shows you the proof before anything reaches your project.**

When a chat changes code, all of this is on from the start, with any model:

1. The work is done in a copy. Your own files change only when you apply.
2. Oriel itself records which test or check ran and whether it passed. The model's word is not used.
3. The result is tied to the exact files it ran on. Change one and the proof is gone.
4. Next to **Apply** it says what is proven. It asks first if a check failed or never ran, if tests that were already there or the
   command that runs them were changed, or if your branch has moved on since.
5. What was checked is written into the merge commit.

What the two closest agents do, from their own documentation on 27 December 2026. They change quickly, so check again before quoting this:

| | Oriel | Hermes Agent | OpenClaw |
|---|---|---|---|
| Works in a copy of your repository | Always | [With `-w`](https://hermes-agent.nousresearch.com/docs/user-guide/git-worktrees) | [Always for projects it cloned; a choice for your own folders](https://docs.openclaw.ai/concepts/managed-worktrees) |
| Wants a check after a code change | On | [`verify_on_stop`, off by default](https://hermes-agent.nousresearch.com/docs/user-guide/configuration) | [One reminder, in local, subagent and background runs](https://docs.openclaw.ai/concepts/agent-loop) |
| Undo | On | [Checkpoints, off by default](https://hermes-agent.nousresearch.com/docs/user-guide/checkpoints-and-rollback) | Worktrees are saved before they are removed |
| Ties the result to the exact files, and asks when you apply | Yes | Not found in its docs | Not found in its docs |

Hermes can be stricter than Oriel in one way: its goals can have a gate, a command that must pass, with test files frozen so the agent
can't edit them. You set that up for each goal.

The coding agents, read the same day. "Not found" means we searched the documentation and did not find it, not that it can't be done:

| Agent | Where it works by default | Undo | Checks and approvals |
|---|---|---|---|
| Claude Code | [A background session makes its own copy before it edits](https://code.claude.com/docs/en/agent-view); others work in your folder unless you ask for a copy | [On, for edits made with its own file tools, not for shell commands](https://code.claude.com/docs/en/checkpointing) | Hooks can require a check. Its command sandbox is off until you turn it on |
| Codex | [Your folder, in a sandbox of the operating system with no network](https://learn.chatgpt.com/docs/agent-approvals-security); [copies are a choice](https://learn.chatgpt.com/docs/environments/git-worktrees) | Not looked at closely | Can review its own work and send approvals to a reviewing model |
| OpenCode | Your folder | [`/undo` and `/redo`](https://opencode.ai/docs/tui) | [Allows nearly everything until you add rules](https://opencode.ai/docs/permissions) |
| Cline | Your folder; its terminal version has `--worktree` | [On, and covers commands too](https://docs.cline.bot/core-workflows/checkpoints) | Its terminal version approves tools by itself by default |
| Goose | Your folder; its docs advise using git | Not found | [Works without asking by default](https://goose-docs.ai/docs/guides/managing-tools/goose-permissions) |
| Pi | Your folder | Not looked at closely | [No built-in permission system; it suggests a container](https://github.com/earendil-works/pi#permissions--containerization) |
| Aider | Your folder, with [a commit for each edit](https://aider.chat/docs/git.html) | `/undo` | [Lints its edits; runs tests with `--auto-test`](https://aider.chat/docs/usage/lint-test.html) |
| OpenHands | Not settled from its docs | Not looked at closely | [An optional critic model scores the work](https://docs.openhands.dev/openhands/usage/agent-canvas/critic) |

We found no mainstream agent that ties a check to the exact files and asks when you apply. **The idea itself is not ours alone:**
[MergeSeal](https://github.com/mergeseal/mergeseal) and
[alibi](https://dev.to/neilxbt/your-coding-agent-said-tests-pass-i-built-signed-tree-fingerprints-to-prove-it-1n18) are small add-ons
that do it for other agents, with signed receipts, which are harder to forge than Oriel's record. Oriel's difference is that it is
built in, on from the start, and in plain words next to the button you press.

None of this measures which agent writes better code. We have not run Oriel against the others on the same tasks.

What the proof does not say: that the tests are good, that the code does what you meant, or that a check outside the project would
pass. Any check counts, also a build, a linter or a single test file, so read which command it names. Files git ignores are not part of it. It covers chats in a git repository. Jobs show their last check in the result and are reviewed by a second model, but
applying one does not ask yet.

If you want the most chat apps, the most ready-made skills or voice, Hermes and OpenClaw are the better choice. For coding alone, with
the strongest models and a large community, choose Claude Code, Codex or OpenCode. For commands locked in by the operating system,
choose Codex.

### Where the others are ahead

Where the alternatives are ahead today, and will stay ahead for a while:
maturity, number of integrations, documentation, and community size. The
plan is to borrow their best ideas (the gateway pattern, self-written skills,
curated memory, opencode's client/server split) rather than compete on
breadth.

## Is it safe

An agent that reads email and web pages and can push code, send messages and
change DNS is a real risk. Safety is part of the design, not a later add-on.

### What could go wrong

| Risk | Example |
|---|---|
| Prompt injection | A web page or email tells the agent to leak a key or push malicious code. |
| Malicious skills or tools | A shared "skill" quietly sends data somewhere. (This has happened in OpenClaw's skill hub.) |
| Agent mistakes | A model deletes the wrong file, merges a broken PR, or sends a wrong email. |
| Exposed service | The dashboard or API is reachable from the internet without login. |
| Leaked secrets | API keys end up in prompts, logs or the repo. |
| Runaway cost or load | A loop of agents hammers a model server or a paid API. |

### How the design answers it

1. **Permission tiers.** Read freely; *propose* writes (branches, drafts,
   planned DNS changes) for review; anything outbound or destructive (merge,
   send, delete, change DNS) needs a person's approval in the app.
2. **Sandboxes.** Code runs in a container or a separate git worktree per
   task, never on the host's own files.
3. **Untrusted input stays untrusted.** Text from email, web pages and files
   is passed to models as data, and tools that act on the outside world check
   permissions in code, not by asking the model.
4. **Secrets never reach models.** Keys live in environment variables and are
   used by tools, not pasted into prompts. The repo holds no secrets.
5. **Reviewed skills only.** Skills and tools are code-reviewed before they
   can be enabled; there is no auto-install from a public hub.
6. **Private by default.** The service listens only on the host until the
   owner account exists, then is reached through a Cloudflare Tunnel, a
   reverse proxy, a VPN or the local network; everyone signs in (owner in
   M1). It runs under its own system account.
7. **Everything is recorded.** The task timeline is an audit log of what each
   agent did and who approved it.
8. **Limits and a stop button.** Per-task budgets for steps, time and paid
   API spend, and a way to stop every agent at once.

The overseer model is a quality check, **not** a security boundary: two
models can be fooled by the same injected text. Security comes from
permissions, sandboxes and human approval.

**Today (M0):** there is no login yet. Run it only on your own machine or a
private network.

## Can it be reproduced

For the project to matter, other people have to be able to run it and get
the same behaviour.

- **One config file.** Model servers, roles, scores and pins are all in
  `config.yaml`; `config.example.yaml` shows every option with placeholders.
- **Standard model API.** It talks to models only through the
  OpenAI-compatible API, which llama.cpp, llama-swap, Ollama, vLLM, LM Studio
  and the cloud providers all speak. No vendor lock-in.
- **Runs anywhere Node runs.** Linux, macOS and Windows, checked by CI on all
  three. Later: a container image and a single installer.
- **Scales down.** The smallest setup is one PC running Ollama with a small
  and a medium model. The same config grows to several machines and sites.
- **Measured, not guessed.** Model scores come from an eval suite with fixed
  tasks per skill, so two installs with the same models fill slots the same
  way.
- **Runs can be replayed.** Each task records the models, prompts and inputs
  used, so a result can be explained or re-run.
- **Open license.** Apache-2.0: anyone can use, change and ship it, including
  businesses, with an explicit patent grant.

### Reference setups

| Size | Hardware | What it runs |
|---|---|---|
| Minimal | One PC with 16 GB RAM | Core, a 1–3B router and a 7–8B worker via Ollama |
| Home lab | A small always-on host with a screen + one model server (e.g. a 32 GB mini PC) | Host: core, router, watchers, voice/whisper. Server: larger mixture-of-experts models |
| Multi-site | One host per site + model servers at each | Each site registers its servers; jobs use the best model anywhere |

## Why this software specifically

| Choice | Why | Considered instead |
|---|---|---|
| TypeScript on Node 22+ | Runs on every OS; the largest pool of contributors; the official MCP SDK; the same language as the UI | Python (harder to install on other people's machines), Go/Rust (fewer AI contributors, slower to start) |
| React + Vite | Familiar to most web developers; fast builds | Svelte, Vue |
| Tauri 2 for apps | Small, fast desktop **and** mobile apps from one web UI | Electron (much larger, no mobile), native apps per platform (too much work) |
| OpenAI-compatible API | Every model server already speaks it | Provider SDKs (lock-in) |
| llama.cpp / llama-swap / Ollama | Run on consumer hardware; swap models on demand | Cloud-only |
| MCP for tools and integrations | An open standard; existing servers for GitHub, files, browsers and more | Custom plugin format |
| SQLite (from M2) | Zero setup, one file, easy backups | Postgres (more to run) |
| Cloudflare Tunnel for remote access | No open ports, nothing to install on your devices | Port forwarding, public dashboards, a VPN on every device |
| Apache-2.0 | Business-friendly, includes a patent grant, common in AI tooling | MIT (no patent grant), AGPL (puts businesses off) |

## Costs

- **Software:** free and open source.
- **Hardware:** whatever you already have; nothing new is required.
- **Optional:** your existing AI subscriptions; cloud API keys per task; a domain for share links; for the
  phone app outside sideloading, an Apple Developer account (yearly fee),
  which also allows TestFlight builds from CI with no Mac needed.

## Risks to the project

| Risk | Mitigation |
|---|---|
| Too broad to finish | Milestones ship one working loop at a time (PLAN.md); four v1 jobs, in order |
| Local models too weak for agent work | Overseer review, per-skill scores, optional cloud models for hard tasks |
| A security incident | The safety design above; a security policy and responsible disclosure before launch |
| Using AI subscriptions breaks their terms | Personal use only; only routes each provider allows (your own Claude Code, "Sign in with ChatGPT", no Gemini subscription); labelled per provider and switched off if terms change |
| One-person project | Contributor guide, CI, small PRs, a second maintainer early |
| No name yet | Placeholder in one config value; rename before launch |

## What success looks like

- **v1:** a stranger installs it from the README on one PC in under 15
  minutes and has an agent open a reviewed PR on their own repo.
- **Launch:** a demo video of agents working across your machines and
  subscriptions with review; docs site; first outside contributors.
- **Early users:** a handful of AI developers and homelabbers running it
  daily on their own repos, models and subscriptions, and telling us what
  breaks.
- **Later:** recognised by AI developers as the self-hosted, multi-model
  personal agent platform.

Open questions are collected in [ROADMAP.md](ROADMAP.md).

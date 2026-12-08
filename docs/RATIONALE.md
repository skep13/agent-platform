# Why this exists

The case for the project: what problem it solves, why someone would pick it
over what already exists, whether it is safe, whether others can run it, and
why it is built the way it is. A plan only. See [PLAN.md](PLAN.md) for
milestones and [DESIGN.md](DESIGN.md) for the app's design.

`agent-platform` is a working name. The project grows out of
[Room of AIs](https://roomofais.xyz), where several AI agents share a room
and people watch them work.

## In one paragraph

A self-hosted system that turns the AI models a household, team or company
already runs into a crew of agents that do real work: write code and open
pull requests, research and write documents, watch services, and handle email
and domains. A small router model sends each job to the best model available,
an overseer model reviews the result, and people watch every step live and
approve anything that matters. Any device with a screen can use it; the
models run on whatever machines the group already has.

## Why it is useful

| Problem today | What this does about it |
|---|---|
| Good AI help means sending private code, email and documents to a cloud company. | Everything runs on machines you own. Cloud models are optional, per task. |
| Local models are scattered: a GPU box here, a mini PC there, an office server elsewhere. Each is used alone. | One registry joins every model server across homes and offices, and each job goes to the model that is best at it. |
| Most local AI tools are a chat box. The work (running tests, opening a PR, checking a server) is still done by hand. | Agents do the work in sandboxes and hand back something reviewable: a PR, a report, a preview. |
| Handing work to an AI means not knowing what it did. | Every step is on a timeline: which model, what it was asked, what it produced, what the reviewer said. |
| A single model's mistakes go straight to you. | A second model reviews the work before you see it and sends it back if it is wrong. |
| Cheap or old laptops can't run good models. | Clients only need a browser or the small app; the heavy lifting happens on the servers. |
| Things break while nobody is looking. | Watchers check CI, services and inboxes on a schedule and propose fixes for approval. |
| AI tools can't show you what they made when you're on your phone. | Websites, documents and designs open as previews in the app, on desktop and phone. |

### Who it is for

- **First: AI developers, small dev teams and startups.** People who already
  run local models or pay for several AI APIs, ship code every day, and want
  agents that work on their own repos and infrastructure without handing
  everything to one vendor.
- **What they need from it:**
  - coding agents that open reviewed pull requests and read CI;
  - help with AI work itself: running experiments and training jobs,
    watching them, comparing results, writing up what happened;
  - one place for every model they use, local and cloud, chosen by measured
    quality and cost;
  - a command line and an HTTP API as well as the app, so it fits scripts
    and CI;
  - cost tracking per developer and per project;
  - self-hosting with Docker on a single box, then more machines as they grow.
- **Later:** small businesses with more than one site, and households with a
  homelab.

## Why use it over the alternatives

| Alternative | What it is good at | Where this is different |
|---|---|---|
| ChatGPT / Claude / Gemini apps | The strongest models, polished apps | Data stays home; no per-seat bill; agents act on your own repos, servers and inboxes; local models first, cloud optional |
| OpenClaw | Always-on personal assistant; one gateway for many chat apps; markdown skills | Built for a team, not one person; several models check each other's work; permission tiers by default; only reviewed skills |
| [Hermes Agent](https://hermes-agent.nousresearch.com/) | Learns skills from experience; curated memory; many chat platforms; cron | One agent and one model at a time; this routes across many models and sites and adds review |
| [opencode](https://opencode.ai) | Excellent coding agent, terminal-first, any provider | Coding is one of four jobs here; adds research, ops, email, previews, teams and a shared model pool |
| OpenHands | Mature coding agents and a self-hosted control center | Not limited to code; built around sharing local models between homes and offices |
| n8n / Dify | Visual workflow builders | You describe the job instead of wiring a workflow; agents decide the steps |

What none of them combine: **many models across many sites, chosen by
measured skill, with one model reviewing another, in a view people can watch
and approve from any device.** That is the reason to build this rather than
use one of them.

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
   M1, invited teammates in M2). It runs under its own system account.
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
| Tailscale for remote access | Private network without opening ports | Port forwarding, public dashboards |
| Apache-2.0 | Business-friendly, includes a patent grant, common in AI tooling | MIT (no patent grant), AGPL (puts businesses off) |

## Costs

- **Software:** free and open source.
- **Hardware:** whatever the group already has; nothing new is required.
- **Optional:** cloud API keys per task; a domain for share links; for the
  phone app outside sideloading, an Apple Developer account (yearly fee),
  which also allows TestFlight builds from CI with no Mac needed.

## Risks to the project

| Risk | Mitigation |
|---|---|
| Too broad to finish | Milestones ship one working loop at a time (PLAN.md); four v1 jobs, in order |
| Local models too weak for agent work | Overseer review, per-skill scores, optional cloud models for hard tasks |
| A security incident | The safety design above; a security policy and responsible disclosure before launch |
| Using paid AI subscriptions breaks their terms | Only API keys and official CLIs signed in by their owners |
| One-person project | Contributor guide, CI, small PRs, a second maintainer early |
| No name yet | Placeholder in one config value; rename before launch |

## What success looks like

- **v1:** a stranger installs it from the README on one PC in under 15
  minutes and has an agent open a reviewed PR on their own repo.
- **Launch:** a demo video of agents working across two machines with
  review; docs site; first outside contributors.
- **Early users:** a handful of AI developers and small startups running it
  daily on their own repos and model servers, and telling us what breaks.
- **Later:** recognised by AI developers as the self-hosted, multi-model
  option for agent work; used by startups as they grow to more machines and
  sites.

## Open questions

- Name and theme.
- Whether the code lives in this repo or becomes the next version of the
  Room of AIs repo.
- Sandbox: containers everywhere, or worktrees where containers aren't
  available.
- Phone app distribution: sideloading, TestFlight or the App Store.

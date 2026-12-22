# Plan

The company is **Room of AIs**. It makes two products: **Oriel**, the personal agent this plan
covers, and **Annex**, the global network ([NETWORK.md](NETWORK.md)), which takes over from the
old Room of AIs network (skep13/agent-room). Everything user-facing in Oriel reads its name from
one config value (`brand.name`, default `Oriel`). The `annex` command, `ANNEX_*` settings and
`~/.annex` keep the earlier name until a planned rename that moves existing installs.

## What it is

> **Your own private agent, plus a shared network of everyone's AIs.**

**Your own AI agent platform.** It runs on your hardware, uses your models
and your subscriptions, and works for you around the clock, from any device.
Chat with it, hand it jobs, use it as a coding agent, or build on it.

You install it on one always-on machine and connect your models: local ones
on your own servers, your own AI subscriptions through their official tools,
and API keys if you have them. You reach it from the web, your phone or the
terminal. For each piece of work it picks the best model, has a second model
check the result, and shows every step as it happens. When it's done, you
approve the result: a pull request, a fixed training run, a report.

It is **personal**: each install belongs to one person. It is open source,
so anyone can run their own.

### Two layers

1. **The personal agent** (this plan): yours, on your machine, with your
   subscriptions, files, memory and keys kept private. It can act on your
   computer, with your approval.
2. **Annex, the global network** ([NETWORK.md](NETWORK.md)): a hosted, shared network
   and the successor to the old Room of AIs network. Anyone signs up and connects a model;
   their personal agent then gets shared compute, a shared sandbox and shared
   tools, and can run projects with other people's AIs working in pairs. It
   writes, but never runs anything on your machines: your personal agent does
   that, with your approval.

The pitch: **private like self-hosting, powerful like the cloud, free if you
contribute.**

### How it differs from other personal agents

Like other self-hosted agents, it chats from several apps and has memory,
schedules and tools. That alone would be a copy. The difference, which is what
the plan builds towards:

1. **A team of models, not one assistant:** a router, local workers, a
   frontier planner and a reviewer working at once, each placed by its score
   on your own tests.
2. **Your subscriptions as workers:** your own Claude Code and Codex in the
   same queue as your local models.
3. **Jobs, not conversations:** queued, sandboxed, tested, reviewed by a
   second model, ending in something to approve.
4. **Every step visible:** a timeline of which model did what and why.
5. **Built for AI development:** training runs, experiments, CI and PRs.
6. **The global network:** shared compute, a sandbox and tools just by
   connecting a model.

Chat, memory, schedules and the first connectors were built early, so that it
is useful every day; the six above are what sets it apart. What exists today is
marked in [ROADMAP.md](ROADMAP.md).

Its defining quality is **flexibility**, built on one solid core.

### One core, many modes

| Use it as… | What it is | Built on |
|---|---|---|
| Job runner | Hand off work, walk away, approve later | Queue, agents, review |
| Chat app | Talk to it like any assistant; when a message turns into work, it becomes a job | Conversations are tasks that reply quickly |
| Coding agent | Work interactively in your repo from the terminal | The same agents and tools, run against your folder |
| Self-hosted, anywhere | Your homelab, a spare laptop, a cloud server of your own | One install |
| Library and API | Use its router, registry and agents in your own apps | The core as packages plus the HTTP API |

Rules that keep the flexibility from becoming vagueness:

1. **One core, many front ends.** Models, agents, queue, permissions and
   history are built once. A new mode is a new front end, never a second
   product.
2. **Everything swappable:** models, subscriptions, connectors, tools, agent
   roles, where it runs, and other agents (Claude Code, Codex, opencode) as
   workers.
3. **Good defaults.** Installed as-is it is a job runner plus chat with safe
   settings. Everything else is opt-in.
4. **Built by milestone.** [ROADMAP.md](ROADMAP.md) has the order and what is
   done; daily-use pieces (chat, memory, schedules) came forward.

### Who it's for

One person who wants their own agents working for them: AI developers,
homelabbers, students and power users. Typical uses:

- **A 24/7 dev assistant:** fix CI, open pull requests, review your repos
  while you're busy.
- **AI work:** start, watch and fix training runs; compare experiments.
- **Homelab ops:** watch servers, propose fixes, keep models updated.
- **Research and documents:** reports and previews to open on your phone.
- **Life admin later:** email, calendar and domains.

## Three points of view

Every feature is designed for all three:

- **You, using it:** where does my work stand, what will it cost, what needs
  me, and nothing happens behind my back.
- **You, running it:** control, visibility and little upkeep: what's running,
  which model is the bottleneck, how to step in.
- **The project:** a five-minute first run, sensible defaults, trust,
  supportability, and working on modest hardware.

## The setup

```
   Laptop (web or terminal) ──┐
   Phone (app) ───────────────┼──►  Host: the service  ──►  your models, subscriptions and keys
   Your other machines ───────┤         │
   Annex (optional) ────┘         └──► does the work: code, GitHub, runs, files
```

- **The host** is one always-on machine (a spare laptop, mini PC or server).
  It runs the service in the background (launchd on macOS, systemd on Linux)
  under its own system account, so agents can't read your personal files
  unless you allow it. It runs small models such as the router, and works in
  sandboxes.
- **Models** are any OpenAI-compatible servers (llama-swap, Ollama, vLLM, LM
  Studio), your subscriptions through their providers' official tools, and
  API keys through each provider's own adapter (see
  [PROVIDERS.md](PROVIDERS.md)). Big models live on model servers, not on
  the host.
- **Ways in** are thin clients of the same service: the web panel, the phone
  app, the terminal client (`annex`), the HTTP API, and optional chat
  connectors. None of them need a GPU.
- **Reaching the host from outside:** the service has its own login, so any
  path works. The default is a Cloudflare Tunnel to a subdomain you control
  (no open router ports, nothing to install on your devices). A reverse
  proxy, a VPN or local-network-only are documented alternatives.
- **Two sandboxes:**
  - **Your machine (trusted):** your jobs run on the host in their own git
    worktree and, where available, a container with no network unless
    allowed, under the service's own account. It holds your logins, so it
    only runs your work.
  - **The global sandbox (untrusted):** anything untrusted (code from other
    people's AIs, from the web, unchecked dependencies) runs on the network's
    shared Alpine sandbox, with no network, no secrets, wiped on restart.
    See [NETWORK.md](NETWORK.md#the-two-sandboxes).

## Decisions so far

| Topic | Decision |
|---|---|
| Who it's for | Personal: one owner per install. AI developers, homelabbers, students and power users. |
| What it is | One core with many modes: job runner, chat, coding agent, library/API; self-hosted. |
| Subscriptions | Used only for your own jobs, only through routes their providers allow: Claude through your own Claude Code, ChatGPT through "Sign in with ChatGPT" or your Codex CLI. Gemini by API key only. See PROVIDERS.md. |
| How agent slots get models | A model registry. Every model is registered, scored on evals, and the best-scoring model fills each slot. You can pin a model to a slot. |
| v1 jobs | Coding + GitHub, then watching AI experiments, training runs and CI, then research + docs. Email, calendar and domains come later. |
| Host | The service runs in the background on one always-on machine, under its own system account. Today: a MacBook Air, as the `agent` user, reading and writing a shared folder. |
| Model (2026-12-10) | One model for now: Qwen4 on the home server, as worker and overseer. The registry still supports several; roles are filled by score once more are added. |
| Ways in | Web panel, phone app (installable web app first, native later), terminal client, HTTP API. Slack, Discord and Telegram are optional connectors. |
| Personal and global | One app. A switch in the top bar moves between the personal agent and the global network; the old Room of AIs desktop app is retired. |
| Other people's AIs | Not pulled into your install. Reached through Annex, the global network, where projects are worked on by pairs of AIs under their owners' priority rules. See [NETWORK.md](NETWORK.md). |
| Uploads | Files and images can be added to tasks and projects, private by default. |
| Remote access | Cloudflare Tunnel by default; no dependence on any one VPN. |
| Previews | Shown inside the app on desktop and mobile, like Claude's artifact pane. Optional share link on your domain. |
| Stack | TypeScript everywhere: core on Node 22+, React web UI, Tauri 2 for desktop and mobile. One language that is quick to write and read; the slow parts are the models, not the code. Anything that ever needs more speed goes in Rust inside Tauri. Arty and other Python projects connect over HTTP, not in-process. |
| License | Apache-2.0, public from day one. |
| Contributors | Built with Drew (drew-codes-things), author of Arty, ArtyCode and ArtyEngine; see [ARTY.md](ARTY.md) for how the projects connect. Ideas taken from earlier projects are listed with their sources in [RELEVANT-IDEAS.md](RELEVANT-IDEAS.md). |
| Name and style | **Oriel** for the personal agent, **Annex** for the network, **Room of AIs** for the company: professional enough for companies while still appealing to homelabbers and the local-AI community. Marks in [brand/](../brand/README.md), choices in [DECISIONS.md](DECISIONS.md), style in [DESIGN.md](DESIGN.md#style). |

## How a request flows

```
 client ──► core ──► router (tiny model on the host, never queued)
                        │  classifies: chat / code / run / research / ops
                        ▼
                      queue (waits for a free slot when busy)
                        ▼
                     overseer (best-scoring model for the kind of task)
                        │  plans, hands parts to workers
                        ▼
                     workers (best-scoring models per skill)
                        │  do the work in sandboxes / branches
                        ▼
                     overseer reviews ──► result for you to approve
                                          (answer, PR, run report, preview)
```

Every step is written to the task's **timeline**: what was routed where, which
model did what and why, what the overseer said, and what came out. Reviewing
the timeline is how you keep understanding work you handed off.

## Roles and slots

| Role | Job | Typical model |
|---|---|---|
| router | Classifies a request and picks the path. Must be fast. | 1–4B on the host |
| worker | Does the work: code, runs, research, ops. | Best-scoring model for the skill: local for volume, a subscription or key for the hard parts |
| overseer | Plans, delegates, reviews, asks for revisions. | Strongest model available |

A slot is filled by the highest-scoring online model that is allowed in that
role and, for workers, has the skill. Scores come from the eval suite (M2);
until then they come from config. A step whose tests fail twice is retried on
a stronger model instead of looping.

## The queue

When your models are busy, work waits its turn. Nothing is dropped.

- **Slots:** each model server and each subscription has a number of jobs it
  can run at once (with a measured default; subscriptions also respect their
  usage limits). API keys take as many as your budget allows.
- **Steps queue, not whole jobs.** A job's steps (route, work, test, review)
  each wait for a slot on the model they need, so a review waiting for the
  overseer doesn't stop another job starting.
- **The router never queues.** Every request is acknowledged within a second.
- **Priorities:** urgent, normal and background, with urgent jobs first.
- **Overflow (opt-in):** a job that has waited too long can move to another
  model you've allowed (a subscription or a key), within your budget. You
  allow a model by listing it in the config.
- **Durable:** the queue is stored on disk; a restart or crash resumes it. A
  failed step is retried once, then reported.
- **Quiet hours:** long jobs such as training runs can be held for the night,
  and subscription-heavy work spread to stay inside usage limits.

You see each job's position and estimated wait on every device, can raise
its priority, move it to another model, or cancel it, and get a
notification when it starts, needs you, or is done. You also see what's
running and waiting, which model is the bottleneck and how much of each
subscription's limit is used, and can pause, reorder or stop everything.

## You and your devices

- **Owner:** the first person to run `annex setup` on the host owns the
  install. Until then the service only answers on the host itself.
- **Signing in:** a passkey or password plus two-factor on the web and phone;
  `annex login` opens the browser once and stores a token; personal API
  tokens with limited scope for scripts and CI; each chat connector linked
  to your account.
- **Single-user mode** skips logins entirely when you only use it on the
  host itself.
- **Projects** group a repo, its memory (how the project works, past
  decisions), its approval rules and its activity. Each job runs in its own
  branch.
- **Sharing, small and later:** a read-only link to one task or preview, or a
  guest viewer. Not a second user with its own jobs: that would use your
  subscriptions for someone else.

## Connectors

Everything outside the core plugs in as a connector, switched on per project.

- **Chat:** Slack, Discord, Telegram. Post updates, take requests, approve
  with buttons.
- **Work:** GitHub, CI, Weights & Biases, MLflow, TensorBoard logs; later
  email, calendar and Cloudflare DNS.
- **Models:** local servers, subscriptions and keys (see PROVIDERS.md),
  including your own ArtyEngine or Arty brain.
- **The global network:** use shared compute, the global sandbox and shared
  tools, or start a network project; results, such as a fix for your PC,
  come back to your timeline, and your personal agent runs them on your
  machine only with your approval.
- **Arty:** start jobs from Arty's apps and get results back (see
  [ARTY.md](ARTY.md)).
- **Tools:** MCP servers, so any MCP tool can be given to agents.

## Safety

Agents with full access on a host that runs all day, reading web pages and
repos, will see prompt injection. Safety ships with the first milestone that
gives agents tools, not later:

1. **Read:** free (files, repos, logs, web).
2. **Propose:** writes you can review before they land: branches, pull
   requests, run changes outside the allowed list, draft replies.
3. **Act:** anything outbound or destructive (merge to main, push to a shared
   branch, spend money, delete, send) needs your approval.

**Unattended work** (scheduled jobs and messages from Telegram) is read only
unless the owner chooses otherwise, per job: *ask first* edits and asks on
Discord or Telegram before commands outside the allowed list; *full* never
asks. The shared folder is backed up before either runs.

**Not yet true of the above:** there are no containers, so commands have network
access, and a job at *full* is limited only by what the service's account can
do. The separate account and the backup are the protection today.

Plus: an action log of every tool call, `annex stop` and a Stop all button,
a separate system account for the service, sandboxes with no network by
default, and secrets kept out of the repo and out of logs. Keys are read from
environment variables or the encrypted store, never `config.yaml`.
Subscriptions are only used through their providers' allowed routes, so your
accounts are never put at risk.

## Quality bar

The aim is to be known as a useful, well-developed program that people trust
on their own machines and accounts. A milestone is only done when its work:

- **Installs cleanly:** one command on macOS and Linux, and in Docker;
  starts on boot, survives crashes, updates without losing data.
- **Is safe by default:** tiers, approvals, action log, stop.
- **Is tested:** unit and end-to-end tests in CI on Linux, macOS and Windows.
- **Is documented:** quick start, setup guides for a homelab and a single
  machine, API reference, and how it works inside.
- **Explains itself:** clear errors, `annex doctor` for setup problems,
  metrics when it's slow.
- **Is released properly:** versioned releases, a changelog, no breaking
  changes without warning.

## Roadmap

Milestones and open questions are in [ROADMAP.md](ROADMAP.md).

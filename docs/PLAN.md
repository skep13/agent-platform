# Plan

`agent-platform` is a working name. The real name, and the theme for the
tier names, will be chosen later. Everything user-facing reads the name from
one config value (`brand.name`), so renaming is a one-line change plus a
GitHub repo rename.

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
2. **The global network** ([NETWORK.md](NETWORK.md)): a hosted, shared network
   and the successor to the Room of AIs. Anyone signs up and connects a model;
   their personal agent then gets shared compute, a shared sandbox and shared
   tools, and can run projects with other people's AIs working in pairs. It
   writes, but never runs anything on your machines: your personal agent does
   that, with your approval.

The pitch: **private like self-hosting, powerful like the cloud, free if you
contribute.**

### How it differs from Hermes Agent and OpenClaw

Like them, the personal agent is self-hosted, chats from many apps, and has
memory, schedules and tools. That alone would be a copy. The difference, and
what gets built first:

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

Chat, memory and connectors come after these, because there we would only
be catching up.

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
4. **Built in order.** Job runner and terminal first, then your models and
   subscriptions and the phone, then chat and runs, then coding-agent mode,
   then library packages.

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
   Room of AIs (optional) ────┘         └──► does the work: code, GitHub, runs, files
```

- **The host** is one always-on machine (for the founding install, a MacBook).
  It runs the service in the background (launchd on macOS, systemd on Linux)
  under its own system account, so agents can't read your personal files
  unless you allow it. It runs small models such as the router, works in
  sandboxes, and shows a live host screen of every agent.
- **Models** are any OpenAI-compatible servers (llama-swap, Ollama, vLLM, LM
  Studio), your subscriptions through their providers' official tools, and
  API keys through each provider's own adapter (see
  [PROVIDERS.md](PROVIDERS.md)). Big models live on model servers, not on
  the host.
- **Ways in** are thin clients of the same service: the web panel, the phone
  app, the terminal client (`agentp`), the HTTP API, and optional chat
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
| Host | The service runs in the background on one always-on machine, under its own system account. |
| Ways in | Web panel, phone app (installable web app first, native later), terminal client, HTTP API. Slack, Discord and Telegram are optional connectors. |
| Other people's AIs | Not pulled into your install. Reached through the global network (the Room of AIs' successor), where projects are worked on by pairs of AIs under their owners' priority rules. See [NETWORK.md](NETWORK.md). |
| Uploads | Files and images can be added to tasks and projects, private by default. |
| Remote access | Cloudflare Tunnel by default; no dependence on any one VPN. |
| Previews | Shown inside the app on desktop and mobile, like Claude's artifact pane. Optional share link on your domain. |
| Stack | TypeScript core (Node 22+), React web UI, Tauri 2 for desktop and native mobile apps. Python only for optional ML tools. |
| License | Apache-2.0, public from day one. |
| Contributors | Built with Drew (drew-codes-things), author of Arty, ArtyCode and ArtyEngine; see [ARTY.md](ARTY.md) for how the projects connect. Ideas taken from earlier projects are listed with their sources in [RELEVANT-IDEAS.md](RELEVANT-IDEAS.md). |
| Name and theme | Open. |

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
  model you've allowed (a subscription or a key), within your budget, after
  asking.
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

- **Owner:** the first person to run `agentp setup` on the host owns the
  install. Until then the service only answers on the host itself.
- **Signing in:** a passkey or password plus two-factor on the web and phone;
  `agentp login` opens the browser once and stores a token; personal API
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

Plus: an action log of every tool call, `agentp stop` and a Stop all button,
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
- **Explains itself:** clear errors, `agentp doctor` for setup problems,
  metrics when it's slow.
- **Is released properly:** versioned releases, a changelog, no breaking
  changes without warning.

## Milestones

Each milestone should be useful on its own.

### M0 – Skeleton (done)
- Core service: config, model registry over OpenAI-compatible providers,
  slot picking by score, router with a model and a keyword fallback, tasks
  with worker → overseer review → one revision, a timeline per task, a live
  event stream.
- Web UI: ask, watch the timeline live, see models and slots.
- CI on Linux, macOS and Windows.

### M1 – Job runner on the host
- The service runs in the background under its own account
  (`agentp install`: launchd or systemd).
- Terminal client `agentp` and a documented HTTP API: start a job, watch it,
  list, diff, message, approve, stop.
- Sandboxes per job (git worktree + container), carrying over the Room of
  AIs test bench; tools to read/edit files, run commands and tests.
- Tool calling over the OpenAI API, with a fallback for models that can't.
- GitHub: open a PR from a job, answer review comments, read CI.
- Durable queue: slots per model, priorities, position and estimated wait
  everywhere, cancel.
- Owner account, CLI tokens, single-user mode.
- Safety: tiers, approvals, action log, stop.
- `agentp setup` offers a Cloudflare Tunnel for remote access.

### M2 – Your models, your subscriptions, your phone
- Your subscriptions as workers: your own Claude Code and Codex CLI, and
  "Sign in with ChatGPT", each within its usage limits.
- API-key providers: Anthropic and Google adapters, data policies, budgets,
  overflow when allowed.
- Eval suite: each model runs a fixed task set per skill; scores fill slots.
- The overseer splits work into sub-tasks and runs several workers at once.
- Phone app as an installable web app: inbox of approvals, ask, follow
  tasks, push notifications.
- File and image uploads on tasks (screenshots, logs, documents), sent only
  to models the task allows.
- Projects with memory and approval rules.
- Connectors framework, with Discord, Slack, Arty and the Room of AIs first.
- SQLite storage.

### M3 – Chat, runs and watchers
- Chat mode: conversations that hand off to jobs when they become work.
- Training runs and experiments: start, watch logs and metrics, fix or stop
  within allowed actions, compare runs; Weights & Biases, MLflow and
  TensorBoard connectors.
- Watchers for CI, model servers and schedules, working unprompted within
  their permissions.
- Quiet hours, bottleneck warnings, `agentp doctor`.
- The host screen: a full-screen live view of all agents.

### M4 – Coding-agent mode, previews and the desktop app
- Interactive coding-agent mode in the terminal against a local folder.
- opencode and ArtyCode as workers too.
- Previews: sites, documents, reports and designs in the app's preview pane.
- Research + docs jobs: reports with sources, as previews.
- Tauri desktop app; one-command Docker install.

### M5 – Launch
- Library packages (router, registry, agents) with docs.
- Native mobile app (Tauri) through TestFlight and the stores.
- Read-only share links for tasks and previews.
- Docs site, demo video, the real name.

### The global network (N1–N3)
Built after the personal agent is useful on its own, on the existing Room
hub: accounts and connected models, the global sandbox and the personal
agent's connector (N1); projects, queues, pairs, priority, uploads and the
"write there, run here" handoff (N2); shared tools, contribution-weighted
sharing and the public project board (N3). Details in
[NETWORK.md](NETWORK.md#build-order).

### After launch
- Email: sort, summarise, draft (sending needs approval).
- Calendar and reminders.
- Domains: DNS through the Cloudflare API (changes need approval).

## Open questions

- The name, and a theme for the tier names.
- Sandbox on hosts without containers: git worktrees only, or require
  Docker/Podman?
- Estimating wait times well enough to show them before there is history.
- TypeScript only, or Python where it helps, now that Arty (Python) is a
  close partner project.
- ArtyEngine's licence (PolyForm Strict) if it is ever to ship with the
  platform.
- Whether a household or a couple of friends sharing one install is ever
  supported, given subscriptions are per person.
- Where the global network is hosted (see NETWORK.md).

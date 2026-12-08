# Plan

`agent-platform` is a working name. The real name, and the theme for the
tier names, will be chosen later. Everything user-facing reads the name from
one config value (`brand.name`), so renaming is a one-line change plus a
GitHub repo rename.

## What it is

**An open, self-hostable AI agent platform that adapts to how you work.**
Chat with it, hand it jobs, use it as a coding agent, or build on it, with
any models (local or cloud), alone or as a team.

You install it on one always-on machine and connect your models: local ones
on your own servers, and cloud ones if you have keys. You and your team reach
it from the web, a phone or the terminal. For each piece of work it picks the
best model, has a second model check the result, and shows every step as it
happens. When it's done, a person approves the result: a pull request, a fixed
training run, a report.

Its defining quality is **flexibility**, built on one solid core.

### One core, many modes

| Use it as… | What it is | Built on |
|---|---|---|
| Job runner | Hand off work, walk away, approve later | Queue, agents, review |
| Chat app | Talk to it like any assistant; when a message turns into work, it becomes a job | Conversations are tasks that reply quickly |
| Coding agent | Work interactively in your repo from the terminal | The same agents and tools, run against your folder |
| Self-hosted or hosted | Your hardware, your cloud server, or a hosted version later | One install, three places to put it |
| Library and API | Use its router, registry and agents in your own apps | The core as packages plus the HTTP API |

Rules that keep the flexibility from becoming vagueness:

1. **One core, many front ends.** Models, agents, queue, permissions and
   history are built once. A new mode is a new front end, never a second
   product.
2. **Everything swappable:** models, connectors, tools, agent roles, where it
   runs, and other agents (opencode, Claude Code, Codex) as workers.
3. **Good defaults.** Installed as-is it is a job runner plus chat with safe
   settings. Everything else is opt-in.
4. **Built in order.** Job runner and terminal first, then teams and chat,
   then coding-agent mode, then library packages, then hosted.

### Who it's for

AI developers and small dev teams or startups (up to about 20 people) who
have some hardware and want agents working for the whole team, not just one
person's laptop. Homelabs are a first-class setup. Households and
multi-office businesses come later.

## Three points of view

Every feature is designed for all three:

- **The user** sends work and wants to know where it stands, what it costs,
  and that nothing happens behind their back.
- **The owner** runs an install (a homelab owner, a startup's admin) and
  wants control, visibility and little upkeep.
- **The product owner** (the project) wants a five-minute first run, sensible
  defaults, trust, supportability and room to grow from 1 to 20 people.

## The setup

```
   Laptop (web or terminal) ──┐
   Phone (app) ───────────────┼──►  Host: the service  ──►  models (local + cloud)
   Slack / Discord (optional) ┤         │
   Teammates' devices ────────┘         └──► does the work: code, GitHub, runs, files
```

- **The host** is one always-on machine (for the founding install, a MacBook).
  It runs the service in the background (launchd on macOS, systemd on Linux)
  under its own system account, so agents can't read the owner's personal
  files. It runs small models such as the router, works in sandboxes, and
  shows a live host screen of every agent.
- **Model servers** are any OpenAI-compatible APIs (llama-swap, Ollama, vLLM,
  LM Studio) plus cloud providers through their own adapters (see
  [PROVIDERS.md](PROVIDERS.md)). Big models live there, not on the host.
- **Ways in** are thin clients of the same service and the same accounts: the
  web panel, the phone app, the terminal client (`agentp`), the HTTP API, and
  optional chat connectors. None of them need a GPU.
- **Reaching the host from outside:** the service has its own login, so any
  path works. The default is a Cloudflare Tunnel to a subdomain the owner
  controls (no open router ports, nothing to install on clients). A reverse
  proxy, a VPN or local-network-only are documented alternatives.
- **Sandboxes:** each job runs in its own git worktree and, where available,
  a container with no network unless allowed. This carries over the test
  bench from the Room of AIs.

## Decisions so far

| Topic | Decision |
|---|---|
| First audience | AI developers, small dev teams and startups; homelabs equally. Households and multi-office businesses later. |
| What it is | One core with many modes: job runner, chat, coding agent, library/API; self-hosted first, hosted later. |
| How agent slots get models | A model registry. Every model is registered, scored on evals, and the best-scoring model fills each slot. Admins can pin a model to a slot. |
| v1 jobs | Coding + GitHub, then watching AI experiments, training runs and CI, then research + docs. Email and domains come after launch. |
| Host | The service runs in the background on one always-on machine, under its own system account. |
| Ways in | Web panel, phone app (installable web app first, native later), terminal client, HTTP API. Slack, Discord and Telegram are optional connectors. |
| Remote access | Cloudflare Tunnel by default; no dependence on any one VPN. |
| Previews | Shown inside the app on desktop and mobile, like Claude's artifact pane. Optional share link on the team's domain. |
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
                     overseer reviews ──► result for a person to approve
                                          (answer, PR, run report, preview)
```

Every step is written to the task's **timeline**: what was routed where, which
model did what and why, what the overseer said, and what came out. Reviewing
the timeline is how a person keeps understanding work they handed off.

## Roles and slots

| Role | Job | Typical model |
|---|---|---|
| router | Classifies a request and picks the path. Must be fast. | 1–4B on the host |
| worker | Does the work: code, runs, research, ops. | Best-scoring model for the skill |
| overseer | Plans, delegates, reviews, asks for revisions. | Strongest model available |

A slot is filled by the highest-scoring online model that is allowed in that
role and, for workers, has the skill. Scores come from the eval suite (M2);
until then they come from config.

## The queue

When the models are busy, work waits its turn. Nothing is dropped.

- **Slots:** each model server has a number of jobs it can run at once (set
  by the owner, with a measured default). Cloud models take as many as the
  budget allows.
- **Steps queue, not whole jobs.** A job's steps (route, work, test, review)
  each wait for a slot on the model they need, so a review waiting for the
  overseer doesn't stop someone else's job starting.
- **The router never queues.** Every request is acknowledged within a second.
- **Fair turns:** when busy, turns rotate between people, so one person's ten
  jobs don't block four others. Priorities (urgent, normal, background) and
  per-person limits sit on top.
- **Overflow (opt-in):** a job that has waited too long can move to a cloud
  model, within the person's or project's budget, after asking.
- **Durable:** the queue is stored on disk; a restart or crash resumes it. A
  failed step is retried once, then reported.
- **Quiet hours:** long jobs such as training runs can be held for the night.

For the **user**: their position and an estimated wait, live on every device;
choices to wait, raise the priority (if allowed), run now on their own cloud
key, or cancel; a notification when it starts, needs them, or is done.

For the **owner**: what's running and waiting, which model is the bottleneck,
average waits and use per person; settings for slots, limits, priorities,
quiet hours and overflow; pause, reorder, cancel and stop all; warnings like
"waits over 30 minutes today, the lab server is the bottleneck".

## People and accounts

- **Owner:** the first person to run `agentp setup` on the host creates the
  owner account. Until then the service only answers on the host itself.
- **Invites:** `agentp invite <name> --role member` or a button in the web
  panel makes a one-time link. Roles: owner, admin, member, viewer.
- **Signing in:** passkeys or password plus two-factor on the web and phone;
  `agentp login` opens the browser once and stores a token; personal API
  tokens with limited scope for scripts and CI; a linked account for each
  chat connector, so a message from Slack carries that person's permissions.
- **Each person has** their own connections (GitHub, cloud API keys, stored
  encrypted and used only for their jobs unless shared), limits (permission
  tier, budget, allowed models) and history.
- **Projects** group a repo, its shared memory (how the project works, past
  decisions), its approval rules (e.g. only two people can merge to main) and
  its activity feed. Each job runs in its own branch, so people's jobs never
  clash.
- **Single-user mode** skips logins for one person on their own machine.
- **Companies** can sign in with their existing provider (OIDC: Google
  Workspace, GitHub, Okta) and export audit logs (M5).

## Connectors

Everything outside the core plugs in as a connector, switched on per project,
acting with the permissions of the person it is linked to.

- **Chat:** Slack, Discord, Telegram, Microsoft Teams. Post updates, take
  requests, approve with buttons.
- **Work:** GitHub, CI, Weights & Biases, MLflow, TensorBoard logs; later
  email, calendar and Cloudflare DNS.
- **Models:** local servers and cloud keys (see PROVIDERS.md), including an
  owner's ArtyEngine or Arty brain.
- **Arty:** start jobs from Arty's apps and get results back (see
  [ARTY.md](ARTY.md)).
- **Tools:** MCP servers, so any MCP tool can be given to agents.

## Safety

Agents with full access on a host that runs all day, reading web pages and
repos, will see prompt injection. Safety ships with the first milestone that
gives agents tools, not later:

1. **Read:** free (files, repos, logs, web).
2. **Propose:** writes a person can review before they land: branches, pull
   requests, run changes outside the allowed list, draft replies.
3. **Act:** anything outbound or destructive (merge to main, push to a shared
   branch, spend money, delete, send) needs a person's approval.

Plus: an action log of every tool call, `agentp stop` and a Stop all button,
a separate system account for the service, sandboxes with no network by
default, and secrets kept out of the repo and out of logs. Keys are read from
environment variables or the encrypted store, never `config.yaml`.

## Quality bar

The aim is to be known as a useful, well-developed program, fit for
professional use and for homelabs. A milestone is only done when its work:

- **Installs cleanly:** one command on macOS and Linux, and in Docker;
  starts on boot, survives crashes, updates without losing data.
- **Is safe by default:** tiers, approvals, action log, stop.
- **Is tested:** unit and end-to-end tests in CI on Linux, macOS and Windows.
- **Is documented:** quick start, setup guides for homelab and team, API
  reference, and how it works inside.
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
- Durable queue: slots per model, position and estimated wait everywhere,
  cancel.
- Owner account, CLI tokens, single-user mode.
- Safety: tiers, approvals, action log, stop.
- `agentp setup` offers a Cloudflare Tunnel for remote access.

### M2 – Teams and many models
- Invites, roles, projects with shared memory and approval rules.
- Fair queue: turns between people, priorities, per-person limits.
- Phone app as an installable web app: inbox of approvals, ask, follow
  tasks, push notifications.
- Connectors framework, with Slack, Discord and Arty first.
- The overseer splits work into sub-tasks and runs several workers at once.
- Eval suite: each model runs a fixed task set per skill; scores fill slots.
- Cloud providers: Anthropic and Google adapters, data policies, budgets,
  overflow to cloud when allowed.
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
- opencode, Claude Code, Codex and ArtyCode as workers.
- Previews: sites, documents, reports and designs in the app's preview pane.
- Research + docs jobs: reports with sources, as previews.
- Tauri desktop app; one-command Docker install.

### M5 – Launch
- Library packages (router, registry, agents) with docs.
- Native mobile app (Tauri) through TestFlight and the stores.
- Company sign-in (OIDC), audit log export, fine-grained permissions.
- Multi-site: several offices registering their own model servers.
- Docs site, demo video, the real name.

### After launch
- A hosted version.
- Email: sort, summarise, draft (sending needs approval).
- Domains: DNS through the Cloudflare API (changes need approval).
- Households and multi-office businesses as audiences.

## Open questions

- The name, and a theme for the tier names.
- Sandbox on hosts without containers: git worktrees only, or require
  Docker/Podman?
- Estimating wait times well enough to show them before there is history.
- TypeScript only, or Python where it helps, now that Arty (Python) is a
  close partner project.
- ArtyEngine's licence (PolyForm Strict) if it is ever to ship with the
  platform.

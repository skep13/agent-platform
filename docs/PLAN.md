# Plan

`agent-platform` is a working name. The real name, and the theme for the
tier names, will be chosen later. Everything user-facing reads the name from
one config value (`brand.name`), so renaming is a one-line change plus a
GitHub repo rename.

## What it is

A self-hosted platform that gives AI developers, small dev teams and
startups private AI agents that do real work: write code and open pull requests, research and write
documents, watch services and CI around the clock, and handle email and
domains. Any device with a browser can use it, and models come from wherever
people already run them.

- **The host** is one always-on computer. It runs the core service and a tiny
  router model, and shows a live screen of what every agent is doing, so
  anyone in the room can watch the work happen.
- **Model servers** are any OpenAI-compatible APIs (llama-swap, Ollama, vLLM,
  LM Studio), in a homelab, an office or the cloud. Users can add their own
  API keys, and run official CLIs like Claude Code or Codex as workers, signed
  in by their owners.
- **Clients** are the web app, and later desktop and mobile apps built with
  Tauri. They need no GPU and no models.

## Decisions so far

| Topic | Decision |
|---|---|
| First audience | AI developers, small dev teams and startups. Families and multi-office businesses later. |
| How agent slots get models | A model registry. Every model is registered, scored on evals, and the best-scoring model fills each slot. Admins can pin a model to a slot. |
| v1 jobs | Coding + GitHub, research + docs, watching + ops, email + domains (in that order of build). |
| Previews | Shown inside the app on desktop and mobile, like Claude's artifact pane. Optional share link on the team's domain. |
| Stack | TypeScript core (Node 22+), React web UI, Tauri 2 for desktop and mobile apps. Python only for optional ML tools. |
| License | Apache-2.0, public from day one. |
| Name and theme | Open. |

## How a request flows

```
 client ──► core ──► router (tiny model on the host)
                        │  classifies: answer / code / research / ops
                        ▼
                     overseer (best-scoring model for the kind of task)
                        │  plans, hands parts to workers
                        ▼
                     workers (best-scoring models per skill)
                        │  do the work in sandboxes / branches
                        ▼
                     overseer reviews ──► result for the user to review
                                          (answer, PR, report, preview)
```

Every step is written to the task's **timeline**: what was routed where, which
model did what, what the overseer said, and what came out. Reviewing the
timeline is how a person keeps understanding work they handed off.

## Roles and slots

| Role | Job | Typical model |
|---|---|---|
| router | Classifies a request and picks the path. Must be fast. | 1–4B on the host |
| worker | Does the work: code, research, ops. | Best-scoring model for the skill |
| overseer | Plans, delegates, reviews, asks for revisions. | Strongest model available |

A slot is filled by the highest-scoring online model that is allowed in that
role and, for workers, has the skill. Scores come from the eval suite (later
milestone); until then they come from config.

## Safety

Agents that run all day and read email and web pages will see prompt
injection. Permission tiers are part of the design, not an add-on:

1. **Read:** free (files, repos, logs, mail, web).
2. **Propose:** writes that a person can review before they land: branches,
   pull requests, draft replies, planned DNS changes.
3. **Act:** anything outbound or destructive (merge to main, send an email,
   change DNS, delete) needs a person's approval in the app.

Secrets never go in the repo. Config with keys lives outside git
(`config.yaml` is gitignored), and keys are read from environment variables.

## Milestones

### M0 – Skeleton (this commit)
- Core service: config, model registry over OpenAI-compatible providers,
  slot picking by score, router with a model and a keyword fallback, tasks
  with worker → overseer review → one revision, a timeline per task, a live
  event stream.
- Web UI: ask, watch the timeline live, see models and slots.
- CI on Linux, macOS and Windows.

### M1 – Coding + GitHub
- Workers run in a sandbox per task (git worktree + container where
  available) with tools: read/edit files, run commands, run tests.
- Tool calling over the OpenAI API, with a fallback for models that can't.
- GitHub integration: open a PR from a task, respond to review comments,
  read CI results.
- Streaming output in the timeline.

### M2 – Many agents
- The overseer splits work into sub-tasks and runs several workers at once.
- Eval suite: each registered model runs a fixed set of tasks per skill; the
  scores fill the slots automatically.
- Users and teams: accounts, per-person permissions.

### M3 – Previews and apps
- Agents publish websites, documents and designs as previews shown in the
  app's preview pane.
- Tauri desktop (macOS, Windows, Linux) and mobile (iOS, Android) apps.
- The host screen: a full-screen live view of all agents.
- Optional share links on the team's own domain.

### M4 – Working unprompted
- Watchers: CI, service health, inbox, schedules.
- Email: sort, summarise, draft (sending needs approval).
- Domains: DNS through the Cloudflare API (changes need approval).
- Permission tiers enforced everywhere.

### M5 – Providers and launch
- Cloud providers by API key; Claude Code / Codex CLIs as workers.
- Multi-site: several homes or offices registering their own model servers.
- Docs site, demo video, the real name.

## Open questions

- The name, and a theme for the tier names.
- Sandbox: Docker/Podman everywhere, or git worktrees only on machines
  without containers?
- Storage beyond JSON files: SQLite when tasks and users arrive (M2).

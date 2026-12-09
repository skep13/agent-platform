# Tether and Global

Tether is the private agent from Room of AIs. It opens in a new chat with the
model and file controls in the composer. A conversation can become a job when the
user asks the agent to take action. Global is a separate collaboration space
with its own projects, jobs and contributed models.

Open [app-preview.html](app-preview.html) in a browser from a local checkout.
Choose **Try an example** to open the import-fix conversation. Expand
**Run activity** for the job timeline, or choose **Inspect patch** for the diff
and checks beside the chat. **Open full review** takes you to approval and
revision controls. **Run example again** walks through the queue and worker
states. Switch to **Global** to select and confirm shared context. Chats,
jobs and model connections in the prototype use sample data.

## App structure

| Area | What the user can do |
|---|---|
| Tether · Chat | Chat, attach selected workspace files, start a job, and reopen recent conversations |
| Tether · Jobs | Find queued, running, stopped and finished jobs. Open any job's timeline |
| Tether · Review | Review proposed changes, inspect results and approve, request changes or reject |
| Tether · Models | Test a local endpoint, connect an API provider, or link a supported subscription |
| Tether · Settings | Manage permissions, budgets and optional connected machines |
| Global · Projects | Create a project, choose its audience, share specific context, submit jobs and review results |
| Global · Contributions | Publish, pause or remove local or API-backed model capacity and manage its limits |

The desktop and web layouts keep new chat and history on the left, with a
centred conversation and a bottom composer. The Personal result drawer opens
on demand and fills the screen on narrow windows. **Commands** (Cmd/Ctrl+K)
provides searchable shortcuts to chats, jobs and model settings. The top bar
labels the modes **Personal** and **Global**. Both use Tether's dark matte look
with the single blue accent and the Extension icon, as set out in
[DECISIONS.md](DECISIONS.md). Global is told apart by its own mark, its
navigation and the "Global · Shared" label in the top bar, not by a second
accent colour. Red appears only for real problems.

## First run and day-to-day flow

1. **Open Tether.** Set up on this computer or connect to an existing private
   Tether instance. Show connected-machine controls after a machine is linked.
2. **Connect one model.** Offer local model, API key or supported subscription.
   Test the connection and explain which provider will receive prompts.
   A failed check keeps the setup in place with a retry action. The user can
   skip optional integrations and start with an example workspace.
3. **Start with a conversation.** Choose or create a workspace. Ask a question
   directly, or start a tracked job from the same conversation. Before work
   starts, show the goal, destination, selected context and permissions.
4. **Follow the job.** Show queued → running → needs review → approved, with
   stopped and failed states. A stalled model can resume from a checkpoint
   with an eligible replacement inside the same scope. If no eligible model
   is available, keep the job paused and offer retry or stop.
5. **Review the result.** Present the output, changed files, checks and reviewer
   findings together. Approving a proposed result and performing an external
   action such as publishing are separate decisions. Requesting changes keeps
   the job and comments attached to the same workspace.

## Global project and contributor flows

- **Enter Global** through its web app or the explicit link in Tether. Entering
  Global never transfers an Tether conversation or changes the scope of an
  existing job.
- **Create a Global job.** Choose the project and how widely its job can be
  shared. Add a task brief and select specific files. Review the destination,
  audience and exact context before confirming. Start with no files selected.
- **Review the shared output.** Show which models built and reviewed it, what
  the shared sandbox checked, and any gaps. Provide an explicit way to save a
  result to Tether without applying changes to a private workspace.
- **Contribute a model.** Use a separate flow to connect eligible local or
  API-backed capacity. Set availability, usage limits and eligible projects.
  Show usage and a pause control. Credits or priority remain a planning decision.
- **Keep personal credentials private.** Global never inherits the Tether
  workspace, history, permissions, connected machines or subscriptions.
  Calling a published Global model from Tether requires an explicit per-job
  scope and preview of the material sent.

## Implementation order

| Pass | Scope |
|---|---|
| 1 · Tether web | Build Workbench, Jobs and Review against the existing task, event, model and review endpoints. Keep setup in config wherever the API lacks support |
| 2 · Tether across devices | Add provider setup, workspace persistence, durable queue and recovery, then connect the terminal and desktop to the same service |
| 3 · Global | Build a separate project area, explicit context sharing, shared jobs and contributor controls behind Global's own permissions |

For the first app release, measure time to first successful job, how often
a user can tell what is waiting for them, and whether they can identify exactly
what will leave Tether before using Global.

## Roadmap coverage and where to find it

Coverage baseline: [GitHub main at dc84915](https://github.com/skep13/agent-platform/tree/dc849159b4ad951ff8727f01bf8ca456bf753fc3).
The top bar uses the repo's **Personal / Global** switch. Each mode keeps its
own navigation, account, work and activity. **Tools** is searchable by task or
feature name and shows which capabilities are represented in GitHub and which
are planned. The walkthrough labels use sample data. Feature detail cards
describe product requirements and can link to a representative interaction.

| GitHub scope | Home in the app | Flow and decisions |
|---|---|---|
| M0 and existing web/CLI | Personal → Chat, Jobs, Review, Models | Start and watch live work. Inspect router decision, roles, scores and pins, nested parallel sub-tasks, the review loop and any retained draft. Leave an owner note to request a revision. CLI and HTTP API share these task records |
| M1 job execution | Personal → Jobs → Queue, Sandbox, GitHub | See slot, priority, position and wait. Cancel or stop. Inspect worktree, changes, command output and tests. Propose a PR, follow CI and review comments |
| M1 host and access | Personal → Settings → Devices, Permissions, Diagnostics | Owner setup, single-user mode, scoped tokens, remote access, private host/VM, runtime health, action log and Stop all |
| M2 providers | Personal → Models → Registry, Providers, Usage | Local model or API setup, connected subscriptions, per-skill evals, per-role assignments, data policy, usage and spend, budgets and approved overflow |
| M2 projects and connectors | Personal → project settings and attachments | Repo, project memory, approvals, file/image scope, GitHub/CI, Discord, Slack, Telegram, Arty, MCP and Global connector |
| M2 and M5 mobile | Personal → device onboarding and Review | Installable phone web app, then native mobile, with job status, approvals and push notifications |
| M3 ongoing work | Personal → Tools → Training and experiments, Watchers | Start and compare runs, logs and metrics, experiment trackers, CI and model health, schedules, quiet hours, recovery and bottleneck warnings |
| M4 desktop, coding and artifacts | Personal → Chat, job result, Tools | Tauri desktop, local interactive coding, OpenCode and ArtyCode workers, previews, source-backed research and documents |
| M5 and later | Personal → results, connectors and developer tools | Read-only links, library packages and API reference. Email drafts, calendar, reminders and Cloudflare DNS are later connector capabilities |
| N1 and current network hub | Global → Account, Shared tools, Contributions | Global auth and linked sign-ins, 2FA/recovery, model and runner tokens, skill tryouts, network sandbox, optional Tether connection |
| N2 collaboration | Global → Projects, Shared jobs | Audience, allowed models, file/image selection, queue, independent pairs, priority, fallback with checkpoints and an explicit handoff back to Tether |
| N3 public network | Global → Contributions, Shared tools, Help | Usage and contribution-weighted access, public board, search/browser/document tools, limits, status, policies and reporting |

CI and storage, packaging, service supervision, provider adapter details,
deployment, metrics, backups and public moderation are engineering or operator
functions. Their user-visible signals belong in onboarding, diagnostics,
status or operator screens. An unset budget, an unavailable model and a
workspace that has no current jobs each have an explicit empty or blocked
state and an action the user can take next.

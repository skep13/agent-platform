# Design plan

A plan only: nothing here is built yet. The product name is a placeholder
(see [PLAN.md](PLAN.md)); the design uses neutral role names (router, worker,
overseer) until the name and theme are chosen.

## Designing from three sides

Every screen is checked from three points of view (see
[PLAN.md](PLAN.md#three-points-of-view)):

- **User:** where does my work stand, what will it cost, what needs me?
- **Owner:** what is the install doing, who is using it, what's the
  bottleneck, how do I step in?
- **Product owner:** does a new person get value in five minutes, are the
  defaults safe, and does it still work at 20 people?

The product is one core with many modes (job runner, chat, coding agent,
library/API). The design gives each mode its own front end on the same
tasks, queue, people and approvals, so switching modes never feels like
switching products.

## Goals

1. **Make the agents' work visible.** At any moment you can see which model
   is doing what, and why.
2. **Make review easy.** Every job ends in something you approve: an answer,
   a pull request, a document or a preview.
3. **Let you hand off and walk away.** Start a coding job or a training run,
   get on with other work, come back to a clear summary.
4. **Fit how developers already work.** The terminal, GitHub, CI and their
   existing experiment trackers come first; the app adds what they lack.
5. **Run on any device.** Low-spec laptops, phones and the host screen are
   just screens; the models run elsewhere.
6. **Look professional,** so the AI dev community takes it seriously.

## Where it appears

All of them are clients of the one service on the host, with the same
accounts. In order of priority:

| Surface | Used for | Milestone |
|---|---|---|
| Terminal client + HTTP API | Hand off work from a terminal, scripts or CI; follow steps; approve; stop | M1 |
| Web panel | Tasks, queue, runs, previews, review, team and settings | M0 onwards |
| Phone app (installable web app) | Inbox of approvals, ask, follow tasks, push notifications | M2 |
| Chat connectors (Slack, Discord, Telegram, Teams) | Optional: requests, updates and approval buttons where a team already talks | M2 |
| Host screen | Always-on view of every agent working, on the host's display | M3 |
| Desktop app (Tauri) | The web panel as an app, with notifications | M4 |
| Native phone app (Tauri mobile) | Face ID to approve, share-to, widgets | M5 |

## Navigation

0. **Inbox:** everything waiting on you, across projects: approvals,
   decisions, budget warnings. The phone app opens here.
1. **Chat:** ask or hand off a job. The agents' steps show live inside the
   conversation.
2. **Tasks:** everything running, queued (with position and wait) or finished, with filters (code,
   experiments, research, ops).
3. **Runs:** training runs and experiments the agents are starting or
   watching, with live metrics and comparisons.
4. **Approvals:** one inbox for everything waiting on a person: PRs to merge,
   plans to OK, runs to stop or restart, spend over budget. Its badge shows on every device.
5. **Previews:** websites, documents and designs the agents made, opened in
   the app.
6. **Watchers:** unprompted jobs (CI, running experiments, model
   servers, schedules) and what
   each last found.
7. **Agents & models:** the registry: model servers and cloud providers,
   scores, cost, which model fills each slot.
8. **Team:** people, roles, invites, projects and their approval rules.
9. **Settings:** connectors (chat, GitHub, experiment trackers, MCP tools,
   later email and Cloudflare), API keys, budgets, queue rules, remote
   access.

## Key screens

- **Chat with live steps.** Each reply shows a compact step list: routed to
  Code, worker `coder`, reviewed by the overseer, PR opened. Tapping a step
  opens its detail.
- **Task detail.** The full timeline: plan, every agent's output, diffs, test
  results, the overseer's notes, the final result. This is where a person
  understands work they handed off.
- **Run detail.** One training run or experiment: status, live metric
  charts, config, log tail, and the agents' notes on what they saw and did
  ("loss went flat at step 4k, lowered the learning rate, restarted"). A
  compare view puts several runs side by side.
- **Terminal output.** The CLI's view of a task: the same steps as the step
  list, in plain text, readable in a narrow terminal and in CI logs.
- **Preview pane.** On desktop it slides in beside the chat, like Claude's
  artifact pane; on a phone it is full screen. It has share, "request
  changes" and version history.
- **Approval card.** What the change is, who proposed it, its risk level, a
  diff or summary, and Approve / Request changes / Reject. The same card on
  every surface.
- **Queue.** For a user: their jobs' positions, estimated waits, and the
  choices to wait, raise priority (if allowed), run now on their own cloud
  key, or cancel. For the owner: everything running and waiting, the
  bottleneck model, waits and use per person, and pause / reorder / cancel /
  stop all.
- **Team and projects.** People with roles, how they connect and their
  limits; invite links; per project the repo, shared memory and approval
  rules.
- **Connectors.** One list of everything that can plug in, each switched on
  per project, showing which account it acts as.
- **Phone inbox.** Big Approve / Changes / Reject actions, a push for each
  item, and a quick way to ask.
- **Models & providers.** Local servers and cloud providers as groups, with
  their models, online status, score and cost per skill, and slot
  assignments with pins.
- **Spend.** Cost per person, per project and per provider against budgets.
- **First-run setup.** Create the owner account, add a model server or API
  key, test it, connect GitHub, optionally set up remote access, run a first
  task. Under five minutes, the same from the CLI.
- **Host screen (later).** A large, glanceable dashboard: agents as live
  cards (model, task, progress), a feed of recent results, health of every
  model server, and items waiting for approval.

## Shared components

Designed once and used everywhere:

- step row
- agent chip (model plus role)
- status dot
- approval card
- diff viewer
- preview frame
- task card
- run card and metric chart
- model card
- cost badge
- queue position and wait
- person chip (name plus role)
- permission badge (read / propose / act)

## Flows to design end to end

1. **Hand off a coding job:** ask from the app or the terminal → approve the
   plan → watch → review the PR → merge.
2. **Hand off a training run:** point it at a script and config → it starts
   the run → it watches metrics and fixes or stops a bad run → a summary and
   comparison with earlier runs.
3. **Busy afternoon:** five people send jobs at once → each sees their place
   and wait → one runs now on their own cloud key → the owner sees the
   bottleneck and raises a slot.
4. **Invite a teammate:** invite link → they sign in on phone and terminal →
   their first job runs under their limits.
5. **Unprompted alert:** a watcher finds failing CI → proposes a fix → the
   fix is approved.
6. **Add a model or provider:** register a server or API key → its models
   are scored on the evals → slots update, with cost shown.
7. **Chat that becomes a job:** a question turns into "fix it" → it becomes
   a queued job without leaving the conversation.
8. **Research (later):** ask → report with sources as a preview → share it.

## Open decisions

1. **Layout.** Chat-first like Claude, a mission-control dashboard, or both by
   device. Recommended: chat-first with a tasks/runs dashboard beside it on
   desktop; mission control only on the host screen.
2. **Visual style.** Calm and minimal (Claude, Linear), dark and technical
   (Vercel, Raycast), or warm and friendly.
3. **Light mode, dark mode, or both.**
4. **Brand name and theme.** Can come last.

## Order of work

1. Settle the open decisions.
2. Layout with no styling: navigation and the key screens.
3. Visual style: colours, type, spacing, components.
4. The terminal client's commands and output.
5. Full web screens for the flows, starting with coding, the queue and
   training runs.
6. The phone app (inbox first), then the host screen.
7. Hand the designs over to build.

First sketches of the web panel, terminal, a chat connector on a phone, the
host screen, a training run and the team screen exist as a design canvas
(kept outside the repo); they use plain wireframe styling until the visual
style is chosen.

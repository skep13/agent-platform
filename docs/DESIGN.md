# Design plan

The [Annex app design and user flows](APP-DESIGN.md) cover Personal and
Global mode. The [interactive walkthrough](app-preview.html) demonstrates
both with sample data. The notes below cover additional screens and
longer-term ideas.

## Designing from three sides

Every screen is checked from three points of view (see
[PLAN.md](PLAN.md#three-points-of-view)):

- **You, using it:** where does my work stand, what will it cost, what
  needs me?
- **You, running it:** what is the install doing, which model or
  subscription is the bottleneck, how do I step in?
- **The project:** does a newcomer get value in five minutes, are the
  defaults safe, and does it run on modest hardware?

The product is one core with many modes (job runner, chat, coding agent,
library/API). The design gives each mode its own front end on the same
tasks, queue and approvals, so switching modes never feels like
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
5. **Run on any device.** Low-spec laptops and phones are just
   screens; the models run elsewhere.
6. **Look professional,** so the AI dev community takes it seriously.

## Where it appears

All of them are clients of the one service on the host, with the same
accounts. In order of priority:

| Surface | Used for | Milestone |
|---|---|---|
| Terminal client + HTTP API | Hand off work from a terminal, scripts or CI; follow steps; approve; stop | M1 |
| Web panel | Tasks, queue, runs, previews, review and settings | M0 onwards |
| Phone app (installable web app) | Inbox of approvals, ask, follow tasks, push notifications | M2 |
| Chat connectors (Discord, Slack, Telegram, Matrix, signed webhook) | Optional: requests, updates and approval buttons in apps you already use | M2 |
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
4. **Approvals:** one inbox for everything waiting on you: PRs to merge,
   plans to OK, runs to stop or restart, spend over budget. Its badge shows on every device.
5. **Previews:** websites, documents and designs the agents made, opened in
   the app.
6. **Watchers:** unprompted jobs (CI, running experiments, model
   servers, schedules) and what
   each last found.
7. **Agents & models:** the registry: model servers and cloud providers,
   scores, cost, which model fills each slot.
8. **Projects:** repos, their memory and approval rules.
9. **Settings:** connectors (chat, GitHub, experiment trackers, MCP tools,
   later email and Cloudflare), API keys, budgets, queue rules, remote
   access.

## Key screens

- **Chat with live steps.** Each reply shows a compact step list: routed to
  Code, worker `coder`, reviewed by the overseer, PR opened. Tapping a step
  opens its detail.
- **Task detail.** The full timeline: plan, every agent's output, diffs, test
  results, the overseer's notes, the final result. This is where you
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
  bottleneck model, how much of each subscription's limit is used, and pause / reorder / cancel /
  stop all.
- **Projects.** Per project the repo, its memory and approval rules, and
  its activity.
- **Connectors.** One list of everything that can plug in, each switched on
  per project, showing which account it acts as.
- **Phone inbox.** Big Approve / Changes / Reject actions, a push for each
  item, and a quick way to ask.
- **Models, subscriptions & providers.** Local servers, your connected
  subscriptions (with route, usage limit and use so far) and API-key
  providers as groups, with
  their models, online status, score and cost per skill, and slot
  assignments with pins.
- **Spend.** Cost per project and per provider against budgets, and use of each subscription's limit.
- **First-run setup.** Create the owner account, add a model server or API
  key, test it, connect GitHub, optionally set up remote access, run a first
  task. Under five minutes, the same from the CLI.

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
- subscription chip (provider, route, limit used)
- permission badge (read / propose / act)

## Flows to design end to end

1. **Hand off a coding job:** ask from the app or the terminal → approve the
   plan → watch → review the PR → merge.
2. **Hand off a training run:** point it at a script and config → it starts
   the run → it watches metrics and fixes or stops a bad run → a summary and
   comparison with earlier runs.
3. **Busy evening:** you send several jobs at once → each shows its place and
   wait → you move one to your Claude Code → you see your GPU box is the bottleneck
   and raise a slot.
4. **Connect a subscription:** sign in to Claude Code or ChatGPT on the host →
   it appears with its route and limit → it is scored and fills the slots it
   wins.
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
   desktop.
2. **Visual style.** Calm and minimal (Claude, Linear), dark and technical
   (Vercel, Raycast), or warm and friendly.
3. **Light mode, dark mode, or both.**
4. **Name:** decided, **Annex**, made by the company Room of AIs (2026-12-09).

## Style

Annex keeps its current look, cleaned up so it reads as professional
software. It has to work for three audiences at once:

- **Homelabbers:** dense, honest status (models, machines, queues), dark mode
  first, nothing hidden behind marketing copy.
- **The local-AI community:** model names, quantisations and scores shown
  plainly; local models treated as first-class next to cloud ones.
- **Companies:** calm, consistent, accessible (WCAG AA), with a light mode,
  clear safety and audit screens, and no jokey copy in serious places.

Rules: one accent colour, a neutral grey scale, one sans and one mono font,
no gradients or glow, sentence case everywhere.

## Order of work

1. Settle the open decisions.
2. Layout with no styling: navigation and the key screens.
3. Visual style: colours, type, spacing, components.
4. The terminal client's commands and output.
5. Full web screens for the flows, starting with coding, the queue and
   training runs.
6. The phone app, inbox first.
7. Hand the designs over to build.

First sketches of the web panel, terminal, a chat connector on a phone, a training run and a team screen exist as a design canvas
(kept outside the repo); they use plain wireframe styling until the visual
style is chosen. They were drawn before the move to personal use, so the
team screen and people in the examples will be replaced.

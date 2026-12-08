# Design plan

A plan only: nothing here is built yet. The product name is a placeholder
(see [PLAN.md](PLAN.md)); the design uses neutral role names (router, worker,
overseer) until the name and theme are chosen.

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

In order of priority:

| Surface | Used for | Milestone |
|---|---|---|
| Web | Main workspace: chat, tasks, runs, previews, review | M0 onwards |
| Command line + HTTP API | Hand off work from a terminal, scripts or CI; follow a task's steps; approve | M1 |
| Desktop app (Tauri) | The web workspace as an app, with notifications | M4 |
| Phone app (Tauri mobile) | Following jobs, approving, viewing previews | M5 |
| Host screen | Always-on view of every agent working | M5 |

## Navigation

1. **Chat:** ask or hand off a job. The agents' steps show live inside the
   conversation.
2. **Tasks:** everything running, queued or finished, with filters (code,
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
8. **Settings:** team members, permissions, connected accounts (GitHub,
   experiment trackers, later email and Cloudflare), API keys, budgets.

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
- **Models & providers.** Local servers and cloud providers as groups, with
  their models, online status, score and cost per skill, and slot
  assignments with pins.
- **Spend.** Cost per person, per project and per provider against budgets.
- **First-run setup.** Add a model server or API key, test it, connect
  GitHub, run a first task. Under five minutes, the same from the CLI.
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
- permission badge (read / propose / act)

## Flows to design end to end

1. **Hand off a coding job:** ask from the app or the terminal → approve the
   plan → watch → review the PR → merge.
2. **Hand off a training run:** point it at a script and config → it starts
   the run → it watches metrics and fixes or stops a bad run → a summary and
   comparison with earlier runs.
3. **Unprompted alert:** a watcher finds failing CI → proposes a fix → the
   fix is approved.
4. **Add a model or provider:** register a server or API key → its models
   are scored on the evals → slots update, with cost shown.
5. **Research (later):** ask → report with sources as a preview → share it.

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
4. Full screens for the flows on the web/desktop, starting with coding and
   training runs.
5. The CLI's output and commands.
6. Phone screens and the host screen.
7. Hand the designs over to build.

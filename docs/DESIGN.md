# Design plan

A plan only: nothing here is built yet. The product name is a placeholder
(see [PLAN.md](PLAN.md)); the design uses neutral role names (router, worker,
overseer) until the name and theme are chosen.

## Goals

1. **Make the agents' work visible.** At any moment you can see which model
   is doing what, and why.
2. **Make review easy.** Every job ends in something you approve: an answer,
   a pull request, a document or a preview.
3. **Let you hand off and walk away.** Start a job on a laptop, follow it on a
   phone, approve it from anywhere.
4. **Run on any device.** Phones, low-spec laptops and the host screen are
   just screens; the models run elsewhere.
5. **Look professional,** so the AI dev community takes it seriously.

## Where it appears

| Surface | Used for |
|---|---|
| Desktop app (Tauri) | Main workspace: chat, tasks, previews, review |
| Phone app (Tauri mobile) | Asking, following jobs, approving, viewing previews |
| Host screen | Always-on view of every agent working: the "companion to the home server" |
| Web | Same as the desktop app, from any browser |

## Navigation

1. **Chat:** ask or hand off a job. The agents' steps show live inside the
   conversation.
2. **Tasks:** everything running, queued or finished, with filters (code,
   research, ops, email).
3. **Approvals:** one inbox for everything waiting on a person: PRs to merge,
   emails to send, DNS changes, plans to OK. Its badge shows on every device.
4. **Previews:** websites, documents and designs the agents made, opened in
   the app.
5. **Watchers:** unprompted jobs (CI, lab health, inbox, schedules) and what
   each last found.
6. **Agents & models:** the registry: model servers per home or office,
   scores, which model fills each slot.
7. **Settings:** team members, permissions, connected accounts (GitHub,
   email, Cloudflare), API keys.

## Key screens

- **Chat with live steps.** Each reply shows a compact step list: routed to
  Code, worker `coder`, reviewed by the overseer, PR opened. Tapping a step
  opens its detail.
- **Task detail.** The full timeline: plan, every agent's output, diffs, test
  results, the overseer's notes, the final result. This is where a person
  understands work they handed off.
- **Preview pane.** On desktop it slides in beside the chat, like Claude's
  artifact pane; on a phone it is full screen. It has share, "request
  changes" and version history.
- **Approval card.** What the change is, who proposed it, its risk level, a
  diff or summary, and Approve / Request changes / Reject. The same card on
  every surface.
- **Host screen.** A large, glanceable dashboard: agents as live cards (model,
  task, progress), a feed of recent results, health of every model server,
  and items waiting for approval.
- **Models & sites.** Each home or office as a group, with its servers and
  models, online status, score per skill, and slot assignments with pins.
- **First-run setup.** Add a model server, test it, invite people, connect
  GitHub. Under five minutes.

## Shared components

Designed once and used everywhere:

- step row
- agent chip (model plus role)
- status dot
- approval card
- diff viewer
- preview frame
- task card
- model card
- permission badge (read / propose / act)

## Flows to design end to end

1. **Hand off a coding job:** ask → approve the plan → watch → review the PR
   → merge.
2. **Research:** ask → report with sources as a preview → share it.
3. **Unprompted alert:** a watcher finds failing CI → proposes a fix → the
   fix is approved from a phone.
4. **Add a new office:** register its model server → its models are scored
   → slots update.

## Open decisions

1. **Layout.** Chat-first like Claude, a mission-control dashboard, or both by
   device. Recommended: both, with chat-first on laptops and phones and
   mission control on the host screen.
2. **Visual style.** Calm and minimal (Claude, Linear), dark and technical
   (Vercel, Raycast), or warm and friendly.
3. **Light mode, dark mode, or both.**
4. **Brand name and theme.** Can come last.

## Order of work

1. Settle the open decisions.
2. Layout with no styling: navigation and the key screens.
3. Visual style: colours, type, spacing, components.
4. Full screens for the four flows, on desktop and phone.
5. The host screen.
6. Hand the designs over to build.

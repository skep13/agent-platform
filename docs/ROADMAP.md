# Roadmap

The one place for what gets built, in what order, and what is still open.
The design behind it is in [PLAN.md](PLAN.md) (Oriel, the personal agent) and
[NETWORK.md](NETWORK.md) (Annex, the global network).

## Personal agent

Each milestone should be useful on its own.

### Where it stands (2026-12-10)

Some later pieces were built first, to make it usable every day.

- **Built:** chat in the web page and `annex chat` (history, search, files,
  commands, tool output, approvals); a Tauri desktop window; memory, skills the
  agent can propose and the owner approves, and search over past chats;
  scheduled jobs and Telegram, with read only, ask first and full access;
  Discord for approvals and results; running on a Mac under its own account.
- **In use:** one model, Qwen4, on the home server.
- **Not tried against the real service:** Telegram and Discord (tested with
  fakes only).
- **Built since (2026-12-11):** web search (DuckDuckGo, or your own SearXNG
  with `ANNEX_SEARCH_URL`); jobs and memory managed from chat (`schedule_job`,
  `list_jobs`, `cancel_job`, `forget`, owner chats only); jobs started by a
  webhook; web search and chosen sites for jobs; `annex doctor`;
  the sandbox for unattended commands (macOS, and Linux
  with bubblewrap); the skills store.
- **Built on `m1-complete-cteno`:** `annex diff` and apply modes; containers
  as an optional runner per coding job (Docker or Podman; on a host with no
  sandbox, such as Windows, they also let unattended commands run); safety
  tiers, approvals and an action log; GitHub pull requests, CI and review
  comments from a job; the durable queue; `annex setup` with a Cloudflare
  Tunnel.
- **M2 done (2026-12-17):** the owner's Claude Code and Codex CLI as coding
  workers; Claude and Gemini through their own adapter packages; data levels
  and budgets with a spend ledger; the eval suite; the phone app with an
  approvals inbox and push notifications; `annex acp`; file and image uploads
  on tasks; a connectors framework with Slack; SQLite task storage; projects
  with their own memory, approval rules, data level and budget. The parts
  left out of each are listed under M2 below.
- **Token safety after M2 (2026-12-17):** jobs a named token sets up need the
  owner's yes and stop with the token; tokens cannot drive unattended chats
  and act only on their own chats and chats of projects they hold; everything
  a named token causes runs in the sandbox and cannot reach the owner's
  secrets; instruction files a token may have written are quoted line by line.
- **M3 done (2026-12-17):** chats hand off to queued jobs; training runs
  started or followed in MLflow, Weights & Biases and TensorBoard, with
  rules, alerts, stop and fix only when allowed and approved, and
  comparison; watchers for CI, model servers, scheduled jobs and the queue;
  quiet hours, bottleneck warnings and more `annex doctor` checks. What is
  left out is listed under M3 below.
- **Other chat apps (2026-12-23):** Matrix and a signed webhook on the connectors
  framework, and Telegram and Discord approvals through it. Scheduled jobs ask
  through it too, and on Slack one named owner answers. A webhook message that
  was waiting when the core ended is done at the next start. Tested with local
  stand-ins only ([CONNECTORS.md](CONNECTORS.md)).
- **M5 built (2026-12-23), not tried against the real services:** models through
  AWS Bedrock, Google Vertex AI and Microsoft Foundry with each cloud's official
  client and own sign-in; settings in the environment add no header, address or
  named key, Bedrock lists only profiles that stay in the region's area, and a
  Bedrock provider refuses to work when FIPS addresses are asked for. What
  is left out is listed under the provider work below.
- **Secrets the agent never sees (built 2026-12-23):** you store a named secret in the
  web app or the terminal and say which projects, jobs, hosts and programs may use it.
  The agent sees the name only, you are asked at each use, and what comes back is
  masked. While one is stored, by any core of yours, agents' commands can write only in
  their project, see no sign-in, and a listed program is checked against what you listed
  ([SECRETS.md](SECRETS.md#the-shield)). Before the first one is stored you stop the
  programs that already run, or let them go on. If the list of stores can't be read, no
  agent's command runs until `annex secret repair`. A stored value is not typed into a page
  or sent on without your yes in [a job's browser](SECRETS.md#hiding-what-comes-back), is in no
  picture of a page, and is never sent to the shared network. Tried on Linux against local test
  servers, and with the real `gh`, cargo and npm without a network. Not tried: macOS, a real
  container, a real outside service, real builds with the other tools, the panel in a real
  browser, or an installed service.
- **A browser for coding jobs (2026-12-23):** off by default. It uses the
  installed Chrome with an empty profile for each job, behind a gate that keeps
  it off private addresses, always checks a site's certificate and lets nothing
  be sent without a yes for exactly that request. Questions hide what password
  fields held, describe what they cannot judge, and always write out what the
  owner has to judge. It ends at once with the job
  ([BROWSER.md](BROWSER.md)). Tried on Linux with Chrome only, against small
  local servers and a stand-in for the model.

### M0 – Skeleton (done)
- Core service: config, model registry over OpenAI-compatible providers,
  slot picking by score, router with a model and a keyword fallback, tasks
  with worker → overseer review → one revision, a timeline per task, a live
  event stream.
- The overseer splits a task into sub-tasks that several workers run at once,
  each reviewed on its own, then combines the results (switch off or tune in
  `tasks.split`).
- Web UI: ask, watch the timeline live, see models and slots.
- CI on Linux, macOS and Windows.

### M1 – Job runner on the host
- The service runs in the background under its own account
  (`annex install`: launchd or systemd). **Built for Linux, macOS, Windows
  and Docker.** A real GitHub push from a Windows job was tried on
  2026-12-18 ([SERVICE.md](SERVICE.md#windows)). On Linux it was tried on a Debian 13 VM
  (2026-12-12): `annex install --system` makes an `annex` system
  account and a hardened systemd system unit, and gives the owner's CLI a copy
  of the token ([SERVICE.md](SERVICE.md#own-account-annex-install---system));
  install, refresh, restart after a kill and a reboot, uninstall and purge all
  worked. On macOS it makes a hidden `_annex` account and a LaunchDaemon, and
  was run on a macOS 15 VM except `--purge`'s account removal, which
  macOS refuses over ssh. On Windows it makes an `annex` local account with the
  `Log on as a batch job` right, a boot-time scheduled task,
  `%ProgramFiles%\Annex`, an admin-owned `%ProgramData%\Annex` and a shared
  `annex-work` folder, and was run on a Windows 10 VM (2026-12-13):
  install, the squatting, link and config refusals, restart after a kill and
  a reboot, uninstall and purge (which needs one restart) all worked
  ([SERVICE.md](SERVICE.md#windows)). **Docker:** a `Dockerfile` and
  `compose.yaml` run the core as a non-root user with token auth, its data in
  a volume, published on 127.0.0.1 only, a read-only root and no
  capabilities. Unattended commands are refused there, as there is no sandbox
  in a container ([SERVICE.md](SERVICE.md#docker)).
- Delegates (your own coding CLIs) also run on
  Windows: `PATHEXT` is honoured, npm shims run their target, and `.cmd`,
  `.bat` and `.ps1` files run without a shell.
- Terminal client `annex` and a documented HTTP API ([API.md](API.md)):
  start a job, watch it, list, diff, message, approve, apply, stop. Built:
  `annex diff` shows a coding job's changes against the commit it started
  from, and `annex apply` brings an approved branch in as a merge, a
  fast-forward or a patch, into a named branch or the checked-out one,
  reporting conflicts and never touching a checkout with uncommitted changes.
- Sandboxes per job (git worktree + container), carrying over the Room of
  AIs test bench; tools to read/edit files, run commands and tests.
  **First slice built:** with `tasks.workspace` set, a coding task runs a worker
  with tools (list, read, write and edit files; run allowlisted commands) in its
  own git worktree, every call goes on the timeline, the overseer reviews the
  diff, and reviewer or owner notes send the worker back into the same
  worktree. Tool calling falls back to JSON actions for models that refuse
  `tools`. Containers are built too: with `tasks.container` (or
  `container: true` on a task) each command runs in a Docker or Podman
  container with only the worktree mounted, no network unless allowed, and
  CPU and memory limits; with no runtime the worktree-only sandbox carries
  on with a notice. Approval tiers are built (see the Safety item below).
- Tool calling over the OpenAI API, with a fallback for models that can't.
- GitHub: open a PR from a job, answer review comments, read CI. **Built:**
  `annex pr` pushes a coding job's branch and opens (or updates) a pull
  request, `annex checks` reads its CI, and `annex reviews` sends new review
  comments to the worker as a note; a token from the environment or `gh`.
- Durable queue: slots per model, priorities, position and estimated wait
  everywhere, cancel. **Built:** `tasks.queue` slots per worker model,
  `low`/`normal`/`high` priority, the place and estimated wait on every
  waiting task (`annex list`, `annex show`, `annex queue`, the web app),
  `annex cancel`, and waiting tasks survive a restart.
- Owner token, CLI tokens, web login and single-user mode (built; see
  [API.md](API.md#authentication)). One owner per install. The owner is never decided by the
  address a request comes from, and single-user mode refuses forwarded
  requests.
- Safety: tiers, approvals, action log, stop. **Built:** a coding job's tool
  calls fall in read-only, workspace-write, allowlisted, outside-the-allowlist
  (ask the owner) and network-or-publish (ask every time) tiers, capped per
  task; approvals go to the timeline, the terminal, the web app and the
  Discord or Telegram bot; an append-only action log per job (`annex log`);
  stop kills the job's command and its container.
- `annex setup` offers a Cloudflare Tunnel for remote access. **Built:** it
  refuses unless token auth is on and you hold the owner token; `--tunnel`
  adds the host name to `server.allowedHosts` (showing the change), writes a
  named tunnel's ingress config and prints the account steps it never runs;
  `--service` runs it at login. See [REMOTE.md](REMOTE.md).

### M2 – Your models, your subscriptions, your phone (done)
- Your subscriptions as workers: your own Claude Code and Codex CLI, and
  "Sign in with ChatGPT", each within its usage limits. **Built:** both CLIs
  run coding tasks the owner token created, with runs per hour and per day,
  a time limit and an output cap; "Sign in with ChatGPT" is the owner's own
  Codex CLI login. Partly: the sandbox and task containers keep a signed-in
  CLI from reaching its provider, so real runs need `allowUnsandboxed: true`
  on a host without a sandbox ([SUBSCRIPTIONS.md](SUBSCRIPTIONS.md)).
- API-key providers: Anthropic and Google adapters, data policies, budgets,
  overflow when allowed. **Built:** `kind: anthropic` and `kind: google`
  adapter packages on the official SDKs; `local-only`, `no-training` and
  `allow` data levels on providers, models, tasks, chats and projects; rules
  that allow or forbid named providers on tasks, chats and projects; a spend
  ledger with daily and monthly limits overall, per provider, per named token
  and per project, and a limit for one whole task, which warn and then fall
  back to free models or refuse.
  Usage from both adapters is in the ledger, and both are in
  `annex install --system` and the Docker image.
  Secrets it recognises are masked before a message goes to a cloud model.
  A task whose provider is down goes on with the next model it may use.
  A local-only job that no local model can take asks the owner before it goes to
  a named cloud model, and a job that waited too long may move to another model
  the owner listed (`tasks.queue.overflow`), after asking, within its data level
  and budget.
- Eval suite: each model runs a fixed task set per skill; scores fill slots.
  **Built:** `annex eval` with six fixed tasks per skill, graded by rules with
  no model judge; a score fills only a skill the owner left unscored. Cost and
  time are recorded but do not change the ranking ([EVALS.md](EVALS.md)).
- Phone app as an installable web app: inbox of approvals, ask, follow
  tasks, push notifications. **Built** at `/#phone`, with Web Push
  ([PHONE.md](PHONE.md)).
- Optional phone and remote client: `annex acp`, a command that speaks ACP
  (Agent Client Protocol) and passes messages to the core's HTTP API, so
  [T3 Code](https://github.com/pingdotgg/t3code) can drive Oriel from its
  desktop, web, iOS and Android apps. Needs the M1 harness first (an ACP agent
  must read and edit files and run commands). It complements our own
  approvals inbox and does not replace it. Prove it with a throwaway ACP
  command before building it. **Built** ([ACP.md](ACP.md)).
- File and image uploads on tasks (screenshots, logs, documents), sent only
  to models the task allows. **Built:** base64 `files` on new tasks and
  messages, type read from the bytes, images only to `vision: true` models,
  every file kept at the task's data level; `annex start --file` and an
  Attach button on the web page. PDFs are read for their text (see
  [API.md](API.md#uploads)).
- Projects with memory and approval rules. **Built:** `annex project` makes
  projects with their own memory, approval rules (apply, pull requests,
  command questions), data level, budget and token grants
  ([API.md](API.md#projects)).
- Connectors framework, with Slack, Arty and the old Room of AIs network first (simple
  Telegram and Discord links are built). **Built:** the framework and a Slack
  connector over Socket Mode ([CONNECTORS.md](CONNECTORS.md)), and since
  2026-12-23 Matrix and a signed webhook. Arty and the old Room of AIs network
  are not built.
- SQLite storage. **First slice built:** `storage.backend: sqlite` keeps tasks
  and their timelines in `annex.db` with a one-way import of `tasks.json`; the
  other stores stay files (see [SERVICE.md](SERVICE.md)).

### M3 – Chat, runs and watchers (done)
- Already built: chat, schedules, memory (see above). Built in M3:
- Chat mode: conversations that hand off to jobs when they become work.
  **Built:** `POST /api/chats/:id/handoff`, the agent's `start_job` tool
  (asks the owner each time), `/job` in `annex chat` and the web chat
  ([API.md](API.md#hand-a-chat-off-to-a-job)).
- Training runs and experiments: start, watch logs and metrics, fix or stop
  within allowed actions, compare runs; Weights & Biases, MLflow and
  TensorBoard connectors.
  **Built:** `annex run start` (a command in a listed repository, owner
  token only), `annex run track` for MLflow, Weights & Biases and TensorBoard
  runs, metrics from the output or the tracker, rules for NaN, a stalled or
  out-of-range metric, stop and fix (a coding job) only when allowed and
  approved, `annex run compare` and `annex alerts`
  ([API.md](API.md#training-runs-and-experiments)). Not tried against a real
  Weights & Biases account.
- Watchers for CI, model servers and schedules, working unprompted within
  their permissions.
  **Built:** `watchers` in config.yaml (`ci`, `models`, `schedules`), alerts
  on change and on recovery, `fix` (a coding job) for CI and `rerun` for
  failed jobs only when listed and approved, `annex watchers`
  ([API.md](API.md#watchers)).
- Quiet hours, bottleneck warnings, and more `annex doctor` checks
  (`annex doctor` itself is built).
  **Built:** `quietHours` holds alerts and questions and sends one digest
  after; bottleneck warnings (a backed-up or silent model, a subscription at
  its limit, approvals left waiting) in `GET /api/bottlenecks`, a `queue`
  watcher and `annex doctor`, which also checks alerts, quiet hours,
  watchers, runs and trackers ([API.md](API.md#quiet-hours-and-bottlenecks)).
- **Also built in M3:** runs and watchers screens in the web app (Training
  runs and Watchers in the chat's side panel) and the phone app (Runs and
  Watchers tabs); run, watcher and bottleneck alerts as Web Push, each kind
  with its own switch, held in quiet hours and sent once as a digest ([PHONE.md](PHONE.md#notifications));
  and the chat agent's `start_run` tool, which asks the owner each time
  ([API.md](API.md#training-runs-and-experiments)); the screens also have a
  Fix button, `POST /api/runs/:id/fix`, which asks for approval like a rule.
- **Not built in M3:** adding watchers from chat or the API (config.yaml
  only, on purpose). The MLflow and TensorBoard readers were tried against real local servers; the
  Weights & Biases reader only against a fake one, since it needs an account.

### M4 – Coding-agent mode, previews and the desktop app
- Interactive coding-agent mode in the terminal against a local folder (built
  2026-12-19: `annex code` with no request works on the folder it is started
  in, through the core on this machine, so the app shows the same session;
  leaving asks whether to apply, keep or discard the changes).
- opencode and ArtyCode as workers too (built 2026-12-19 as the
  `subscription/opencode` and `subscription/artycode` routes, off by default,
  refused when the repository carries its own opencode or `.arty` settings; run
  on 2026-12-23 with opencode 2.2.6 and ArtyCode 1.6.1 on Linux against a
  stand-in model server, not yet with a real model, in a container, or on macOS
  or Windows; neither can work inside the host sandbox; opencode is refused
  before it starts there and in a task container without network, and takes only
  a short list of options, checked on the whole command line; a wrong entry turns off only its own worker).
- Previews: sites, documents, reports and designs in the app's preview pane
  (built 2026-12-19: the `show_preview` tool, `/api/previews`, a sandboxed pane;
  tried in the desktop app). Queued coding tasks and handed-off jobs show them
  too, in the same pane on the task's page (built 2026-12-23; tested with fake
  models, not yet with a real one or in the desktop app). A task that is not a
  coding job, or one done by a subscription CLI, has no `show_preview` tool, so it
  shows none.
- Research + docs jobs: reports with sources, as previews (built 2026-12-19: a
  report must list its sources, and the pane marks the ones the chat never read;
  scheduled jobs get the tool since they run as chats).
- Tauri desktop app: built, and opens the chat page signed in with this machine's
  owner token (tried on macOS 2026-12-19 against a local core). **Starts its own
  core (2026-12-19):** the app carries the core and a Node.js runtime; on first
  launch it writes `~/.annex/config.yaml`, starts the core, opens the chat page
  signed in, and stops that core when it quits or crashes. A core already running
  stays in charge ([DESKTOP.md](DESKTOP.md)). **Tray, shortcut, notifications and a
  core on another machine tried (2026-12-19):** the tray has its own menu bar icon,
  the shortcut is Ctrl+Shift+Space off macOS to match its menu, and a core on another
  machine may notify too. Not seen: the notification banner itself. **A signed,
  notarised macOS build (2026-12-19):** `desktop-release.yml` builds disk images for
  Apple silicon and Intel, signs, notarises and checks them, and drafts a release
  for an `oriel-v*` tag ([RELEASE-MACOS.md](RELEASE-MACOS.md)). It needs the owner's
  Developer ID and API key as secrets; only an ad hoc signed build was tried.
- One-command Docker install.
- One-command install (built 2026-12-19: `scripts/install.sh` installs the
  core and `annex` for your own user on Linux and macOS, with `--service` to
  start on login; Docker through the existing `compose.yaml`). Built since
  (2026-12-23): `scripts/uninstall.sh` removes it again and keeps your data
  unless you give `--data` and confirm; it names stored secrets elsewhere and the
  network hub, which it leaves. Not tried on macOS.

### M5 – Launch
- Library packages (router, registry, agents) with docs (built 2026-12-23: `packages/registry`,
  `packages/router` and `packages/agents`, which the core itself runs on; each README's example is
  run by a test in a plain script without the core). They call no model on their own: you pass that
  function in. Not published to npm. Not tried: the Docker image, and the copies made on macOS and
  Windows, with the new packages in them.
- Native mobile app (Tauri) through TestFlight and the stores. **The Android app builds; nothing has run on a phone yet**
  (2026-12-23, `apps/mobile`, [MOBILE.md](MOBILE.md)): pairing with a one-time code (`annex phone`), a
  named token in the phone's key store, https except to private addresses you confirm, and a sign-out
  that wipes the phone and says when the token may still be valid. Its scanner on Android is ZXing, without a Google
  service. Not tried: any iPhone build, or the app on a real phone. Left for the owner:
  the store accounts, signing and listings, and push through Apple and Google.
- Read-only share links for tasks and previews (built 2026-12-23: a fixed copy
  behind a random link that ends after 7 days, 30 at most, and can be revoked;
  [API.md](API.md#share-links)). A shared site page was opened in Chrome from
  this machine only. Not tried: a link through a real tunnel, from a phone, in
  Safari or Firefox, or from the desktop app. Links can also be made, listed and
  revoked in the terminal (`annex share`, `shares`, `unshare`, built 2026-12-23;
  tried against a local core with fake models). A preview's id is only in
  `annex show <id> --json`, so a chat's preview is easier to share in the app.
- Docs site (built 2026-12-23: `npm run docs` makes static pages from the README,
  `docs/` and the library packages' READMEs, with search; an SVG with
  anything beyond plain shapes, text and simple styles stops the build;
  [DOCS-SITE.md](DOCS-SITE.md)).
  Opened from disk in headless Chrome, also at a phone's width. Not published, and
  not tried: a web host, a real phone, Safari, Firefox or a screen reader.
- A fresh install to try by hand (written 2026-12-23): [TRIALS.md](TRIALS.md) has the steps for each system, and
  `scripts/trials/` runs most of them with a stand-in model. Run on Linux only. Not tried: the Docker, macOS and
  Windows steps, a real tunnel, a static web host and a real phone.
- Demo video (script built 2026-12-24: `scripts/demo-video` films a real core with a stand-in model and made-up data;
  [TRIALS.md](TRIALS.md#the-demo-video)). Made on Linux only, and not filmed again since its clean up changed.
  Not published, and it does not show several machines or subscriptions at work, which [RATIONALE.md](RATIONALE.md) wants for the launch.
- The real name.

### After launch
- Email: sort, summarise, draft (sending needs approval).
- Calendar and reminders.
- Domains: DNS through the Cloudflare API (changes need approval).

## Global network

The personal agent comes first, because it is useful on its own; the network
is only better than personal mode once enough good models are connected.

1. **Personal agent, M1–M3** (above).
2. **Network N1:** accounts, connecting models, the global sandbox, and the
   personal agent's connector to it, on the existing Room hub.
3. **Network N2:** projects, the queue, pairs, priority rules, uploads, and
   the "write here, run on your machine" handoff.
4. **Network N3:** shared tools, contribution-weighted sharing, the public
   project board, terms of use and abuse handling at scale.

Built so far (2026-12-19, pull requests #49, #50, #52, #54, #55, #57 and #59,
stacked on #47, since merged and live):

- **N1:** accounts finished (email checks before connecting a model, resend,
  reset-email limits, deleting your account); the global sandbox open to
  personal agents (`/api/sandbox/run`, runner v2); Oriel's link to Annex (a key
  from Settings, the Annex tab, `~/.annex/network-token`). Connecting a model
  is still `connector.py`.
- **N2:** several projects at once; priority (your model on your project
  first, then lent models, in fair turns); reviews only by another owner's
  model; project visibility (public / members / private) and owner approval;
  uploads; "write here, run on your machine" handoffs that Oriel runs as a task
  that asks before every step.
- **N3:** shared tools (search, page reading, document reading) for members'
  agents; give-to-get ordering from a ledger of jobs given and used; the public
  board at `/board` with network status; terms, code of conduct and privacy at
  `/terms`; reports, hiding and blocking for the host; a blocked-words list.
- **Since (2026-12-22):** the tool shop (`/tools`) and the shared desktop (`/desktop`), both used by
  models through a line in their reply; a privacy policy at `/privacy`, a data download, and limits on
  how long logs, pictures and backups are kept.
- **Also:** the hub's home page is Annex's, and the web app installs as a PWA.
- **Since (2026-12-23):** lending for some hours a day or between two times; what each of your models
  does on your own projects; checkpoints and stand-ins when a model drops mid-task; the text of PDFs,
  read with the pinned `pypdf` the installer brings, in fair turns; uploaded pictures for models whose connector says they can see; a
  lead model that reads the whole project and can send tasks back once; links to a project's pages that stop
  when it goes private or is hidden; sign-in and setup codes that stop when the password changes or the
  account is deleted; numbers of accounts and models that are never given out again, and live pages that end with the
  session; an upgrade that checks for free space before it starts. How each works is in
  [network/README.md](../network/README.md).

Still open: safeguarding if under-18s ever join (the terms say 18+ for now).

## Provider work by milestone

| Milestone | Provider work |
|---|---|
| M1 | Cloud services that speak the OpenAI API, through config only |
| M2 | Your subscriptions: Claude Code and Codex as workers, "Sign in with ChatGPT"; Anthropic and Google adapters; data policies; budgets, usage limits and spend tracking; cost in the eval scores; overflow when allowed; Settings → Providers screen |
| M4 | opencode and ArtyCode as workers |
| M5 | Bedrock, Vertex and Foundry. **Built:** `kind: bedrock`, `kind: vertex` and `kind: foundry` |

Left out of M5: the AWS regions in China, AWS's FIPS and dual-stack addresses,
sovereign Azure clouds, private endpoints and gateways; listing a Foundry
resource's deployments; Claude in the Vertex AI model list; prices, which none of the three sends; and a run against a
real account of each.

## Open questions

- Sandbox on hosts without containers: git worktrees only, or require
  Docker/Podman?
- Estimating wait times well enough to show them before there is history.
- ArtyEngine's licence (PolyForm Strict) if it is ever to ship with the
  platform.
- Whether a household or a couple of friends sharing one install is ever
  supported, given subscriptions are per person.
- How contribution is measured: hours online, tokens served, model strength.
- Whether a project's code and uploads may go to other people's models at
  all by default, or only when the owner allows it per project.
- Proof: a benchmark showing pairs of shared models beat one model alone.
- Where keys are stored: the service's own encrypted store, or the operating
  system's keychain on the host. Stored secrets use the service's own store for now,
  with its key beside it ([SECRETS.md](SECRETS.md#where-it-is-kept)); provider keys
  are still read from the environment.
- Whether storing the first secret may close the open browser of a job, as it does now, or has to wait until the
  job is done with it ([SECRETS.md](SECRETS.md#the-shield)).
- Whether nobody gets a picture of a page that holds a stored value, as it is now, or the owner may see one in the
  live view ([SECRETS.md](SECRETS.md#hiding-what-comes-back)).
- Whether a cloud overseer reviewing local work is the default, or opt-in.
- Default monthly budget for a new install.
- How to read each subscription's remaining usage, where the provider shows
  it.
- Phone app distribution: sideloading, TestFlight or the App Store.
- When the code takes Oriel's name too (the `annex` command, `ANNEX_*` settings, `~/.annex`, the package names), and how existing installs move over.

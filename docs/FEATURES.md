# What Oriel does

Oriel is pre-1.0 and changing fast: expect breaking changes to config, the HTTP API and where data is stored. See
[ROADMAP.md](ROADMAP.md) for what comes next. To install it, see the [README](../README.md#install-oriel).

## What works today

- **Model registry** over any OpenAI-compatible server (llama-swap, Ollama,
  vLLM, LM Studio, cloud APIs). Models are discovered from `/v1/models`.
  Anthropic's Claude and Google's Gemini models use their own adapters on
  official SDKs (`kind: anthropic` or `kind: google`), and models on AWS Bedrock,
  Google Vertex AI and Microsoft Foundry use those clouds' own clients and sign-ins
  (`kind: bedrock`, `vertex` or `foundry`). See [CLOUD-MODELS.md](CLOUD-MODELS.md).
- **Slots by score:** router, worker and overseer slots go to the best-scoring
  online model allowed in that role. Pin a model to a slot in config.
- **Routing:** a router model classifies each request (answer, code,
  research, ops), with a keyword fallback when no router model is up.
- **Review loop:** a worker answers, the overseer reviews, and the worker
  gets one revision if the overseer asks for it.
- **Sub-tasks:** the overseer can split a task into a few sub-tasks.
  Independent ones run at once, each reviewed on its own, and the overseer
  combines the results into one answer for you to approve. With no overseer,
  or a plan it cannot use, the task runs with one worker as before.
  - Splitting is on by default. It costs one extra overseer call per task,
    made before any work starts (up to 60 seconds), even for a short
    question. To switch it off, set `tasks.split.enabled: false` in
    `config.yaml`.
  - Each sub-task goes to the best-scoring worker for its skill that has
    room. If that worker is busy it goes to the next best one, even one
    without the skill. A worker pinned in `slots.worker` is used instead
    while it is online: sub-tasks wait for it. If it goes offline, they go
    to the best online worker, as single tasks do.
  - `tasks.split.maxConcurrency` limits sub-task calls at once per model.
    Single tasks, planning and combining are not limited by it.
  - If combining or reviewing the combined answer fails, or no overseer is
    online to combine, the best draft available is used (the revised answer,
    else the combined answer, else the successful sub-task results listed
    under their titles), followed by what did not complete, and you approve
    that instead. The timeline says why.
- **Timeline:** every step of every task is recorded and streamed live to the
  web UI, with each sub-task nested under its parent.
- **Owner token:** one owner per install. Every API call needs the owner
  token the core makes on first start (or a named token from `annex token
  new`), and the web UI asks for it once.
- **Chat and Code:** a switch in the web UI. Chat is for questions and shared
  files. Code is for a project, with its sessions listed together and
  instructions made for programming. When the model changes a line, Oriel looks
  for the same line in the project's other files and asks about them once
  before the model may finish. `scripts/coding-bench` measures how well a model
  codes this way.
- **Read only, Allow and Auto:** what a Code session may do. In Auto the chat's model
  judges each command outside the allowed list against the owner's own messages
  (`packages/core/src/auto.ts`). A fixed list of commands that can't be undone always
  asks, and so does an unclear answer. Only the owner's own turns use it.
- **Accounts:** Claude and ChatGPT answer in chats through their own programs, in
  the chat's copy (`packages/core/src/accounts.ts`). Oriel only asks those programs
  whether they are signed in. A chat goes on in one session of the program, and
  a message sent while it works is passed on. Nothing chooses these models by itself. GitHub's
  sign-in is shown too, for pushes and pull requests.
- **Chat in the browser:** the web UI opens on a chat page with saved chats
  and history, step-by-step tool output, slash commands, a models panel, a
  changes panel and a shared-files panel. Chats that edit code work in their
  own git worktree, and nothing reaches your repository until you apply it.
  Next to **Apply** it says which check passed on exactly those files, and it
  asks first when that is not so (see [RATIONALE.md](RATIONALE.md#the-clear-reason-to-pick-oriel)).
  Files dropped on the page go to a shared folder: `ANNEX_DROP_DIR` if
  set, else `/Users/Shared/annex/work` (made by `annex install --system` on
  macOS) or `/Users/Shared/agent-work` when one exists, else `~/annex-files`.
- **Chat in the terminal:** `annex chat` is the same conversation from a
  terminal, using the same saved chats. It can start in plan mode (read
  only), shows diffs, and can undo, apply or discard changes. Sessions can be
  resumed with `--continue`, `--resume <id>` or by listing chats with
  `/chats`. Run it in a folder on the machine that runs the core to work
  there; outside a git repository it is read only.
- **Memory and skills:** the agent keeps short notes (memory) and how-to
  files (skills) as plain text you can edit in the web UI. Facts about you
  have a list of their own, and a new note can take the place of older ones.
  It can propose a skill or a change to one, by itself or when you type
  `/learn`, but nothing is used until you approve it. It can also search your
  earlier chats, best match first, and open the place it found. A long chat
  keeps its beginning after it is summarised.
- **Second look at code (off by default):** before it says a code change is
  done, a helper that can only read compares it with what you asked for. What
  it finds goes back to the agent once. See
  [HARNESS-COMPARISON.md](HARNESS-COMPARISON.md#a-second-look).
- **Scheduled jobs:** prompts that run daily, weekly or every 15 minutes or
  more, from the web UI. Each job has an access level: read only, ask first
  (commands outside the allowed list go to you), or full. Jobs that may act
  copy the shared folder first and keep the last ten backups.
- **Telegram and Discord:** a paired Telegram chat, or the Discord user ID you
  set, can talk to the agent and receive job results, with the access level you
  set (read only by default). On Discord the bot answers only you, in direct
  messages. Approval questions on Discord are answered with a reaction.
- **Slack, Matrix or your own service:** optional connectors for chatting,
  starting jobs and answering approval questions, off until you set them up.
  See [CONNECTORS.md](CONNECTORS.md).
- **Coding from another machine:** `annex code "<request>"` runs a coding
  task on the server in its own git worktree under `~/.annex/sandboxes`,
  asks before commands outside an allowed list, then lets you apply, revise
  or reject the diff. `annex repos` lists what the server allows. Needs
  `tasks.workspace` in `config.yaml`; see [docs/REMOTE-CODE.md](REMOTE-CODE.md).
- **Chats that become jobs:** `/job` in a chat (or the agent, after asking
  you) hands the conversation to a queued job, a coding job with `/job code`.
- **Training runs:** `annex run start <name> -- python train.py` runs a
  training command in a listed repository and reads its metrics from the
  output; `annex run track` follows a run in MLflow, Weights & Biases or
  TensorBoard. Oriel alerts on NaN, a stalled or out-of-range metric, and
  stops a run or starts a coding job to fix it only if the run allows it and
  you say yes. `annex run compare` puts runs side by side. See
  [docs/API.md](API.md#training-runs-and-experiments).
- **Watchers and quiet hours:** watchers in `config.yaml` check CI, model
  servers, scheduled jobs and the queue on a timer and alert on Discord,
  Telegram, Slack, Matrix or a webhook when something changes; they act only when allowed and
  you say yes. `quietHours` holds alerts overnight and sends one digest after.
  `annex doctor` lists bottlenecks too.
- **Terminal harness:** `annex-chat` and `annex-code` (from `packages/core`)
  run the same agent directly in a terminal, without the server. They also
  take MCP servers you configure and can hand a task to a command-line agent
  you are already signed in to.
- **Run it on login:** `annex install` writes a systemd user unit (Linux) or
  a LaunchAgent (macOS); `annex uninstall` removes it. Windows is not
  supported yet. See [docs/SERVICE.md](SERVICE.md). `annex install
  --system` runs the core under its own account on Linux and macOS.
- **Desktop app:** `apps/desktop` is a Tauri app around the chat page. It
  carries its own core: on first launch it writes a default config under
  `~/.annex`, starts the core and opens the chat page signed in, and quitting
  it stops that core. A core that is already running stays in charge. The
  network hub's provider sign-ins (Google, GitHub or company SSO) open in your
  system browser and return to the app through an `annex://` link. See
  [docs/DESKTOP.md](DESKTOP.md). CI builds it without a core;
  [docs/RELEASE-MACOS.md](RELEASE-MACOS.md) covers the signed macOS build.
- **Websites:** the Room of AIs, Oriel and Annex sites, plus an Annex app
  preview on sample data, build from the design lab in `apps/chat-design`
  (`npm run build:sites -w @agent-platform/chat-design`; `npm run dev:sites`
  to preview them live). See [docs/DEV-SITE.md](DEV-SITE.md) for the
  password-protected test site.
- **Network hub code:** `network/` holds the hub, connector, sandbox runner,
  tool shop and shared desktop, ported from the earlier Room of AIs project. This
  is Annex code and stays separate from a personal install.
- **Terminal client:** `annex` starts, lists, shows, watches, approves, stops
  and sends notes to tasks over the [HTTP API](API.md). A note sent to a
  task waiting for approval asks the worker for a revision.


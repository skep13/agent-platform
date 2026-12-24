<p align="center"><img src="brand/oriel.svg" width="72" alt="" /></p>

# Oriel and Annex

*From [Room of AIs](https://roomofais.xyz).*

Room of AIs is building two distinct products. Both are free, with nothing to buy:

- **Oriel**, a private personal agent. It is the app in this repository.
- **Annex**, a model co-op where contributors share capacity and gain access
  to the wider pool. It is open and early; its hub code is in `network/`.

The three marks are in [`brand/`](brand/README.md): Lit windows for Room of
AIs, the Oriole for Oriel and the Extension for Annex.

> **Names in the code.** The app shows the name Oriel. The terminal command,
> settings and folders still use the earlier name: the command is `annex`,
> settings start with `ANNEX_` and data lives in `~/.annex`. They will change
> in one step later, so existing installs keep working until then.

## Oriel, the personal agent

The personal agent is an AI workspace for one owner, in the spirit of
OpenClaw and OpenCode. It has a persistent private workspace and can
use the owner's local models, API keys and supported AI subscriptions. The
owner can use it through a desktop app, web UI or terminal, choosing the
surface that fits the work: a chat-focused app, access from a browser, or a
developer-focused CLI and terminal UI.

The agent can chat, take jobs, work with files and code, and keep useful
context across sessions. The owner controls its connected accounts, files,
memory, permissions and machines. A personal machine or VM connected by its
owner stays private to that owner; it is not contributed to Annex.

## Annex, the shared network

Annex is a separate shared platform for people whose own setup
cannot run every model or handle every task. Contributors make local or
API-key-backed model capacity available to a shared pool. In return, they
gain access to models and compute contributed by others: spare capacity
goes first to the people whose models have done the most for others.
Personal subscriptions are never pooled or used by Annex.

Instead of finding, running and coordinating several models yourself, send a
scoped task to Annex. The network can match it to available models, have
models work and review in sequence or in parallel, run code in a shared
sandbox, and return the result for you to inspect. The goal is to make a
modest local setup more capable without each person having to own and
operate the whole model fleet.

Contributors control when their models are available and what work they may
take. A personal machine or VM connected to the personal agent is private to
its owner; it is not an Annex worker or shared sandbox. Annex only receives
the task content and resources a project owner explicitly shares.

Oriel may optionally use a model published to Annex when the
owner chooses to. That provides access to the model only. It does not share
the personal agent's workspace, files, memory, credentials or connected
machine with Annex. Any data sent for a task must be explicitly selected
and shared under that task's rules.

| | Oriel (personal agent) | Annex (shared network) |
|---|---|---|
| Purpose | A private agent for one owner | A model co-op: contribute capacity, access the wider pool |
| Interfaces | Desktop app, web UI and terminal | A separate Annex web experience and network services |
| Models | Owner's local models, API keys and supported subscriptions | Contributed local models and API-key-backed models |
| Workspace and machine | Private to the owner | Shared sandboxes are separate from personal machines |
| Contributor return | Not applicable | Priority for spare capacity, by how much work your models have done for others |
| Work | Private conversations, coding and jobs | Routed model collaboration, review and sandboxed tests |
| Relationship | Can optionally call published Annex models | Does not gain access to the personal agent or its environment |

Built for AI developers, homelabbers, students and power users. See
[docs/PLAN.md](docs/PLAN.md) for the product plan and
[docs/NETWORK.md](docs/NETWORK.md) for the Annex network plan.

> **Status: early.** Oriel runs and is usable, but it is
> pre-1.0 and changing fast. Expect breaking changes, including to config,
> the HTTP API and where data is stored; don't run it anywhere you can't
> afford to lose data. See [docs/ROADMAP.md](docs/ROADMAP.md) for what comes next.

This repository currently contains the early implementation of Oriel. Annex is a separate product: its hub is in `network/`,
and its service and shared resources are not part of a personal install.

## What works today

- **Model registry** over any OpenAI-compatible server (llama-swap, Ollama,
  vLLM, LM Studio, cloud APIs). Models are discovered from `/v1/models`.
  Anthropic's Claude and Google's Gemini models use their own adapters on
  official SDKs (`kind: anthropic` or `kind: google`, see below), and models on
  AWS Bedrock, Google Vertex AI and Microsoft Foundry use those clouds' own
  clients and sign-ins (`kind: bedrock`, `vertex` or `foundry`).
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
- **Chat in the browser:** the web UI opens on a chat page with saved chats
  and history, step-by-step tool output, slash commands, a models panel, a
  changes panel and a shared-files panel. Chats that edit code work in their
  own git worktree, and nothing reaches your repository until you apply it.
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
  files (skills) as plain text you can edit in the web UI. It can propose a
  skill, but nothing is used until you approve it. It can also search your
  earlier chats.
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
  See [docs/CONNECTORS.md](docs/CONNECTORS.md).
- **Coding from another machine:** `annex code "<request>"` runs a coding
  task on the server in its own git worktree under `~/.annex/sandboxes`,
  asks before commands outside an allowed list, then lets you apply, revise
  or reject the diff. `annex repos` lists what the server allows. Needs
  `tasks.workspace` in `config.yaml`; see [docs/REMOTE-CODE.md](docs/REMOTE-CODE.md).
- **Chats that become jobs:** `/job` in a chat (or the agent, after asking
  you) hands the conversation to a queued job, a coding job with `/job code`.
- **Training runs:** `annex run start <name> -- python train.py` runs a
  training command in a listed repository and reads its metrics from the
  output; `annex run track` follows a run in MLflow, Weights & Biases or
  TensorBoard. Oriel alerts on NaN, a stalled or out-of-range metric, and
  stops a run or starts a coding job to fix it only if the run allows it and
  you say yes. `annex run compare` puts runs side by side. See
  [docs/API.md](docs/API.md#training-runs-and-experiments).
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
  supported yet. See [docs/SERVICE.md](docs/SERVICE.md). `annex install
  --system` runs the core under its own account on Linux and macOS.
- **Desktop app:** `apps/desktop` is a Tauri app around the chat page. It
  carries its own core: on first launch it writes a default config under
  `~/.annex`, starts the core and opens the chat page signed in, and quitting
  it stops that core. A core that is already running stays in charge. The
  network hub's provider sign-ins (Google, GitHub or company SSO) open in your
  system browser and return to the app through an `annex://` link. See
  [docs/DESKTOP.md](docs/DESKTOP.md). CI builds it without a core;
  [docs/RELEASE-MACOS.md](docs/RELEASE-MACOS.md) covers the signed macOS build.
- **Websites:** the Room of AIs, Oriel and Annex sites, plus an Annex app
  preview on sample data, build from the design lab in `apps/chat-design`
  (`npm run build:sites -w @agent-platform/chat-design`; `npm run dev:sites`
  to preview them live). See [docs/DEV-SITE.md](docs/DEV-SITE.md) for the
  password-protected test site.
- **Network hub code:** `network/` holds the hub, connector, sandbox runner,
  tool shop and shared desktop, ported from the earlier Room of AIs project. This
  is Annex code and stays separate from a personal install.
- **Terminal client:** `annex` starts, lists, shows, watches, approves, stops
  and sends notes to tasks over the [HTTP API](docs/API.md). A note sent to a
  task waiting for approval asks the worker for a revision.

## Quick start

To install it for yourself on Linux or macOS (needs git and Node 22 or newer;
no sudo), clone the repository, pick a release tag, check it out and run its
script for that same tag:

```bash
git clone https://github.com/skep13/agent-platform.git
cd agent-platform
git tag --sort=-creatordate
git checkout <tag>
sh scripts/install.sh --ref <tag>
```

It puts the code in `~/.local/share/agent-platform`, the `annex` and
`annex-core` commands in `~/.local/bin`, and a config in
`~/.annex/config.yaml` (the same file the desktop app uses), written only when
missing. Add `--service` to start the core on login. Run it again with a newer
tag to update, and `sh scripts/uninstall.sh` to remove it; your data stays
unless you ask for it to go. See [docs/SERVICE.md](docs/SERVICE.md#install-script)
for the options, and the [Docker](docs/SERVICE.md#docker) section for a
container instead.

To work on the code itself: needs Node 22 or newer; works on Linux, macOS and
Windows.

```bash
npm install
cp config.example.yaml config.yaml   # then point it at your model servers
npm run dev                          # core on :4400, web UI on :5173
```

Open http://localhost:5173. The first start makes the owner token, a file
called `owner-token` in the data directory (`./data`, mode 0600), and the web
UI asks you to paste it once. `cat data/owner-token` shows it.

To use the terminal client, build it and put `annex` on your path:

```bash
npm run build
npm link -w @agent-platform/cli
annex start "Write a haiku about tea" --watch
```

`annex --help` lists the commands. It talks to http://127.0.0.1:4400 unless
you pass `--server <url>` or set `ANNEX_SERVER`. On the same machine it finds
the owner token by itself when you run it from the folder that holds `data/`
(or set `ANNEX_DATA_DIR`). For another device or a script, make a named token
and pass it with `ANNEX_TOKEN` (or `--token`, which other users of the
machine can see in the process list):

```bash
annex token                 # where the owner token is stored
annex token new laptop      # prints a new token once
annex token list            # names and dates only
annex token revoke laptop
annex install               # start the core on login (systemd user unit or LaunchAgent)
annex install --print       # show what it would write, write nothing
annex install --force       # replace a service file of that name that it did not make
annex uninstall             # stop it and remove what install made
```

Once the core is running, `annex code` works with the agent on the folder you
are in: each step shows as it happens, changes go to a working copy first, and
`/apply` (or saying so when you leave) brings them into your folder. `annex
chat` is the same session for talking. `annex code "<request>"` hands a coding
task to the server instead (set `tasks.workspace` in `config.yaml` first):

```bash
annex code                                   # work on this folder in the terminal
annex code --continue                        # pick up the newest session for this folder
annex chat --continue                        # resume the latest saved chat for this repository
annex chat --plan                            # read only: no edits or commands
annex repos                                  # repositories the server lets you work on
annex code --repo myapp "fix the failing test"
annex apply <id>                             # merge a finished task's branch
```

The desktop app needs Rust and the Tauri prerequisites for your system. Its
build puts the core and a Node.js runtime inside the app bundle
([docs/DESKTOP.md](docs/DESKTOP.md)):

```bash
npm -w @agent-platform/desktop run dev       # run it (opens a running core)
npm -w @agent-platform/desktop run build     # build Oriel.app with its own core
```

To run the checks CI runs (type checks and tests for core, the provider
adapters, cli and web, then a build): `npm run check && npm run build`.

Set `server.auth: "off"` in `config.yaml` to drop the token on a machine only
you use; the core then refuses to listen on anything but loopback, refuses to
start with `server.allowedHosts` set, answers only loopback `Host` names, and
refuses any request carrying a forwarding header such as `X-Forwarded-For`.
A tunnel or reverse proxy needs token mode: auth off is not safe behind one.

API keys go in environment variables named in `config.yaml`
(`apiKeyEnv`), never in the file itself.

### Claude models with an API key

Claude models use `kind: anthropic`, which the core hands to the adapter in
`packages/provider-anthropic` (Anthropic's official TypeScript SDK) instead
of a compatibility endpoint, so tool calls, refusals and prompt caching work
as Anthropic defines them:

```yaml
providers:
  - id: claude
    kind: anthropic
    apiKeyEnv: ANTHROPIC_API_KEY
```

- `baseUrl` may be left out; it defaults to `https://api.anthropic.com`. If
  you give one, leave off `/v1`, since the SDK adds it.
- With `apiKeyEnv` or `apiKeyFile` set, the core reads the key and refuses
  to call the model when it is missing. With neither, the SDK signs in on its
  own (`ANTHROPIC_API_KEY`, or a profile from `ant auth login`).
- Each request asks Anthropic to cache the prompt. `temperature` is not sent:
  the SDK's Messages request has no such setting. A reply that stops with
  `refusal`, or that reaches `max_tokens` part way through a tool call, is
  reported as an error rather than passed on.
- The configured key is pinned on every request, so `ANTHROPIC_CUSTOM_HEADERS`
  cannot swap in another credential. Errors never repeat the server's own
  wording, which could echo a key back: they read like
  `claude/<model>: HTTP 404 not_found_error`, and the SDK's own logging is
  off. A request's time limit covers the whole call: sign-in exchanges,
  retries and a streamed reply included, and a stopped call is cancelled,
  not left running.
- `annex chat` finds an `ANTHROPIC_API_KEY` in the environment and offers it
  through this adapter.
- `annex install --system` and the Docker image have the adapter.
- Thinking blocks go back unchanged between tool turns. They are left out when
  the model, the tools, the instructions or an earlier message changed since,
  because the service refuses them then.
- The service reports tokens but no cost: set a `price` on the provider, or a
  spend limit cannot count it (see [docs/API.md](docs/API.md#budgets-and-spend)).

### Gemini models with an API key

Gemini models use `kind: google`, which the core hands to the adapter in
`packages/provider-google` (Google's official TypeScript SDK,
`@google/genai`) instead of the OpenAI-compatible endpoint. It takes a
Gemini API key from AI Studio:

```yaml
providers:
  - id: gemini
    kind: google
    apiKeyEnv: GEMINI_API_KEY
```

- `baseUrl` may be left out; it defaults to
  `https://generativelanguage.googleapis.com`. If you give one, leave off
  `/v1beta`, since the SDK adds it.
- Set `apiKeyEnv` or `apiKeyFile`: the adapter needs the key from the core
  and does not fall back to `GEMINI_API_KEY` or `GOOGLE_API_KEY` on its own.
  The configured key, address and API version are passed to the SDK
  explicitly, so the SDK's environment variables (`GOOGLE_GEMINI_BASE_URL`,
  `GOOGLE_GENAI_USE_VERTEXAI` and the like) cannot change them.
- System text, JSON mode, streamed text, tool calls and results, and model
  lists (all pages) use Gemini's own API. A tool call that arrives without an
  id gets a stable generated one so its result can be paired with it, and a
  tool call's thought signature is sent back with it on the next turn.
- A reply stopped for safety, recitation or any reason other than a normal
  finish, a reply with no candidates or no content, and a reply that reaches
  `MAX_TOKENS` part way through a tool call are reported as errors rather
  than passed on.
- Errors never repeat the server's own wording: they read like
  `gemini/<model>: HTTP 400 INVALID_ARGUMENT`, and the SDK's own logging is
  off. A request's time limit covers the whole call, retries, a streamed
  reply and every model page included, and a stopped call is cancelled, not
  left running.
- `annex chat` finds a `GEMINI_API_KEY` in the environment and offers it
  through this adapter. A config that names the OpenAI-compatible endpoint
  with the default kind keeps working as before.
- API keys only: no subscription sign-in. For Vertex AI use `kind: vertex`, below.
- Like the Anthropic adapter, it needs a `price` before a spend limit can
  count it.

### Models through AWS Bedrock, Google Vertex AI and Microsoft Foundry

Three more kinds reach models in a cloud account you already have, through that
cloud's official client and with that cloud's own sign-in. Nothing is used until
you add one:

```yaml
providers:
  - id: aws
    kind: bedrock
    region: us-east-1
    # profile: work               # a profile in your AWS configuration
    # apiKeyEnv: MY_BEDROCK_KEY   # or a Bedrock API key; not both
  - id: vertex
    kind: vertex
    project: my-project
    region: global                # or eu, us, europe-west4...
  - id: foundry
    kind: foundry
    resource: my-resource         # https://my-resource.services.ai.azure.com
    include: [my-gpt, claude-prod] # the names of your deployments
    # apiKeyEnv: MY_FOUNDRY_KEY   # otherwise your Microsoft Entra sign-in
```

| Kind | Client | Sign-in, when no key is named |
|---|---|---|
| `bedrock` | AWS SDK for JavaScript (the Converse API), for every model | What the AWS SDK finds: the `AWS_*` variables, `aws login`, `aws sso login`, `~/.aws`, or the role of the machine |
| `vertex` | Google's SDK for Gemini, Anthropic's Vertex client for Claude | Application Default Credentials: `gcloud auth application-default login`, the file named in `GOOGLE_APPLICATION_CREDENTIALS`, or the machine's service account. It takes no key |
| `foundry` | OpenAI's SDK on the resource's `/openai/v1` address, Anthropic's Foundry client for Claude | What Azure Identity finds: `az login`, the `AZURE_*` variables, or a managed identity |

- **Sign-ins stay where they are.** The configuration names a profile, a variable
  or a file. A key written into it is refused, and the message does not repeat
  it. Commands the agent runs do not get the core's `AWS_*`, `GOOGLE_*` and
  `AZURE_*` variables. In the sandbox, the clouds' folders in the home folder,
  the files those variables point at and every `apiKeyFile` are hidden as well.
- **The address comes from the region or the resource**, and both are checked, at
  the start and before each request. `baseUrl` cannot be set for `bedrock` and
  `vertex`; for `foundry` it may be your resource's `services.ai.azure.com` or
  `openai.azure.com` address and nothing else. Variables such as
  `AWS_ENDPOINT_URL` and `OPENAI_BASE_URL` change nothing, and a redirect is not
  followed. No variable adds a header either: `ANTHROPIC_CUSTOM_HEADERS`,
  `OPENAI_CUSTOM_HEADERS` and `GOOGLE_CLOUD_QUOTA_PROJECT` are not used for these
  kinds. A quota project written in the Google credentials file is still sent.
- **FIPS addresses are not supported, and asking for them stops the provider.**
  When `AWS_USE_FIPS_ENDPOINT` is `true`, or `use_fips_endpoint` is in the AWS
  profile in use, a `bedrock` provider lists no models and sends nothing. The error
  names the setting and where it was found. If you must use FIPS, remove the
  provider; if not, turn the setting off. `AWS_USE_FIPS_ENDPOINT=false` overrides
  a profile, as in AWS's own tools.
- **Dual-stack addresses are not used.** `AWS_USE_DUALSTACK_ENDPOINT` and
  `use_dualstack_endpoint` in a profile change nothing: calls go to the region's
  usual address. `annex doctor` says so for the variable, but not for a profile.
- **Not supported:** the AWS regions in China, sovereign Azure clouds, private
  endpoints and gateways.
- **Where your text is processed.** A Bedrock model whose name starts with `us.`,
  `eu.` or `global.` is an inference profile, and AWS may run it in other regions
  than the one you set. `global` on Vertex AI is any region too. A Foundry
  deployment of a global type does the same. Choose the name, the region or the
  deployment type to match what you need.
- **Which client.** On `vertex` and `foundry` a model with `claude` in its name
  goes to Anthropic's client and any other to Google's or OpenAI's. Keep `claude`
  in the name of a Claude deployment on Foundry.
- **The model list.** Bedrock lists the text models and inference profiles of the
  region, whether or not your account may use each. Profiles that may run outside
  the region's area are left out: with `eu-west-1` only those that stay in `eu-`
  regions are listed, so no `global.` or `us.` one is picked for you. To use one,
  name it in `include`, which then has to name every model you want. The area is
  the first part of the region's name, so `ap-` covers all of Asia Pacific. Vertex
  AI lists Google's Gemini chat models; name Claude models in `include`. Foundry lists nothing to a
  model client, so `include` is required. With `include` only the sign-in is
  checked: a name with a mistake shows up when it is first used. A key you name,
  and any AWS sign-in, is then only found, not tried: `annex doctor` says so and
  marks it neither good nor bad.
- **The same rules as other cloud models:** data levels, masking of secrets,
  budgets, `vision: true` for images, and stop. They send tokens but no cost, so
  set a `price` before a spend limit can count them. Prompt caching is asked for
  on Claude; the others cache by their own rules.
- `temperature` is not sent to Claude on any of them, nor to any Foundry model,
  since many refuse it. Foundry models are given `max_completion_tokens`.
- The Models panel and `annex doctor` show the cloud, the region or resource, the
  sign-in used and, when it does not work, what to do. Errors never repeat the
  service's own words.
- `annex install --system` and the Docker image have these adapters, but not your
  own sign-in: see [docs/SERVICE.md](docs/SERVICE.md#cloud-sign-ins).

None of this has been used with a real AWS, Google Cloud or Azure account yet. It
is tested with the real clients against a local stand-in server.

## Layout

| Path | What |
|---|---|
| `packages/core` | The core service: config, registry, router, tasks, chat, the coding agent, HTTP API; also the `annex-chat` and `annex-code` commands |
| `packages/registry` | Library: the list of models, their skills, scores and data levels, and which one fills a slot ([README](packages/registry/README.md)) |
| `packages/router` | Library: what kind of work a request is ([README](packages/router/README.md)) |
| `packages/agents` | Library: the agent loop with its rules, for your own model and tools ([README](packages/agents/README.md)) |
| `packages/cli` | The terminal client, `annex` (also `annex install` and `annex uninstall`) |
| `packages/provider-anthropic` | The adapter for Claude models (`kind: anthropic`, and Claude on Vertex AI and Foundry), on Anthropic's official SDK |
| `packages/provider-google` | The adapter for Gemini models (`kind: google`, and Gemini on Vertex AI), on Google's official SDK |
| `packages/provider-bedrock` | The adapter for models on AWS Bedrock (`kind: bedrock`), on the AWS SDK |
| `packages/provider-foundry` | The adapter for models on Microsoft Foundry (`kind: foundry`), on OpenAI's official SDK and Azure Identity |
| `apps/web` | The web UI: the chat page and task board (React + Vite) |
| `apps/desktop` | The desktop app (Tauri) |
| `apps/chat-design` | The design lab, and the Room of AIs, Oriel and Annex websites built from it (`npm run build:sites`) |
| `network` | The Annex hub, connector and sandbox, with the sign-in (ported from the original Room of AIs; Python) |
| `brand` | The chosen marks: Room of AIs, Oriel and Annex |
| `scripts` | Helpers: `move-core-to-agent.sh` (run the core as its own macOS user), `deploy-dev.py` and `devsite.py` (the test site), `set-lab3-key.sh`, and `oriel-icons.py` (the app icons from the Oriole) |
| `docs/DECISIONS.md` | Decisions already made by the owner |
| `docs/COLLABORATION.md` | How people and assistants work together here, with the hand-off log |
| `docs/PLAN.md` | Decisions, architecture and milestones |
| `docs/DESIGN.md` | The app's design plan: screens, flows, open decisions |
| `docs/NETWORK.md` | The global network: shared compute, sandbox and tools, projects with pairs of AIs |
| `docs/API.md` | The HTTP API: endpoints, shapes, status codes and errors |
| `docs/REMOTE-CODE.md` | Coding from another machine with `annex code` |
| `docs/BROWSER.md` | A browser for a coding job: turning it on, what it asks, its limits |
| `docs/MOBILE.md` | The native phone app: pairing, addresses, building it for Android and iPhone, what was tested |
| `docs/TERMINAL-HARNESS.md` | The terminal harness plan and build order |
| `docs/HARNESS-FEATURES.md` | What the terminal harness does and how each part behaves |
| `docs/APP-DESIGN.md` | The app walkthrough design, with `docs/app-preview.html` |
| `docs/DEV-SITE.md` | The password-protected test site |
| `docs/SERVICE.md` | Running the core as a service: `annex install`, API key env file |
| `docs/ROADMAP.md` | Milestones, build order and every open question |
| `docs/SECRETS.md` | Secrets an agent can use but never see: storing one, who may use it, limits |
| `docs/PARTNERS.md` | Companies and communities that could give models or compute |
| `docs/PROVIDERS.md` | How cloud providers connect: sign-in, data policies, routing, cost control |
| `docs/SUBSCRIPTIONS.md` | Your own Claude Code, Codex CLI, opencode and ArtyCode as coding workers: config, limits, off switch, what Oriel can and cannot control |
| `docs/RELEVANT-IDEAS.md` | Ideas to bring in from our earlier projects and Drew's, with links to the source |
| `docs/ARTY.md` | How Drew's Arty, ArtyCode and ArtyEngine connect, and what we borrow |
| `docs/RATIONALE.md` | Why it exists: usefulness, alternatives, safety, reproducibility, tech choices |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), the [code of conduct](CODE_OF_CONDUCT.md) and [how to report security problems](SECURITY.md).

## Taking part

[CONTRIBUTING.md](CONTRIBUTING.md) to send a change, [SUPPORT.md](SUPPORT.md) for help,
[GOVERNANCE.md](GOVERNANCE.md) for how decisions are made, [SECURITY.md](SECURITY.md) to report a
vulnerability privately, and [CHANGELOG.md](CHANGELOG.md) for what changed.

## Contributors

- [skep13](https://github.com/skep13): owner
- [drew-codes-things](https://github.com/drew-codes-things): core, Windows and the terminal harness

## License

[Apache-2.0](LICENSE)

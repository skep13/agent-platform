# Tether

*A product of [Room of AIs](https://roomofais.xyz).*

Room of AIs is building two distinct products: a **private personal agent**
and **Room of AIs Global**, a model co-op where contributors share capacity
and gain access to the wider pool. The personal agent is
called **Tether**.

## The personal agent

The personal agent is an AI workspace for one owner, in the spirit of
Hermes, OpenClaw and OpenCode. It has a persistent private workspace and can
use the owner's local models, API keys and supported AI subscriptions. The
owner can use it through a desktop app, web UI or terminal, choosing the
surface that fits the work: a chat-focused app, access from a browser, or a
developer-focused CLI and terminal UI.

The agent can chat, take jobs, work with files and code, and keep useful
context across sessions. The owner controls its connected accounts, files,
memory, permissions and machines. A personal machine or VM connected by its
owner stays private to that owner; it is not contributed as Room of AIs
Global compute.

## Room of AIs Global

Room of AIs Global is a separate shared platform for people whose own setup
cannot run every model or handle every task. Contributors make local or
API-key-backed model capacity available to a shared pool. In return, they
gain access to models and compute contributed by others, with network
credits or priority access planned as the way to account for contributions.
Personal subscriptions are never pooled or used by Global.

Instead of finding, running and coordinating several models yourself, send a
scoped task to Global. The network can match it to available models, have
models work and review in sequence or in parallel, run code in a shared
sandbox, and return the result for you to inspect. The goal is to make a
modest local setup more capable without each person having to own and
operate the whole model fleet.

Contributors control when their models are available and what work they may
take. A personal machine or VM connected to the personal agent is private to
its owner; it is not a Global worker or shared sandbox. Global only receives
the task content and resources a project owner explicitly shares.

The personal agent may optionally use a model published to Global when the
owner chooses to. That provides access to the model only. It does not share
the personal agent's workspace, files, memory, credentials or connected
machine with Global. Any data sent for a task must be explicitly selected
and shared under that task's rules.

| | Personal agent | Room of AIs Global |
|---|---|---|
| Purpose | A private agent for one owner | A model co-op: contribute capacity, access the wider pool |
| Interfaces | Desktop app, web UI and terminal | A separate Global web experience and network services |
| Models | Owner's local models, API keys and supported subscriptions | Contributed local models and API-key-backed models |
| Workspace and machine | Private to the owner | Shared sandboxes are separate from personal machines |
| Contributor return | Not applicable | Planned network credits or priority access for contributed capacity |
| Work | Private conversations, coding and jobs | Routed model collaboration, review and sandboxed tests |
| Relationship | Can optionally call published Global models | Does not gain access to the personal agent or its environment |

Built for AI developers, homelabbers, students and power users. See
[docs/PLAN.md](docs/PLAN.md) for the product plan and
[docs/NETWORK.md](docs/NETWORK.md) for the Global network plan.

> **Status: early.** Only the skeleton (milestone M0) works today. Expect
> breaking changes; don't run it anywhere you can't afford to lose data. See
> [docs/ROADMAP.md](docs/ROADMAP.md) for what comes next.

This repository currently contains the early implementation of the personal
agent. Room of AIs Global is a separate product and remains in the planning
stage; its service and shared resources are not part of a personal install.

## What works today

- **Model registry** over any OpenAI-compatible server (llama-swap, Ollama,
  vLLM, LM Studio, cloud APIs). Models are discovered from `/v1/models`.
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
  token the core makes on first start (or a named token from `tether token
  new`), and the web UI asks for it once.
- **Terminal client:** `tether` starts, lists, shows, watches, approves, stops
  and sends notes to tasks over the [HTTP API](docs/API.md). A note sent to a
  task waiting for approval asks the worker for a revision.

## Quick start

Needs Node 22 or newer. Works on Linux, macOS and Windows.

```bash
npm install
cp config.example.yaml config.yaml   # then point it at your model servers
npm run dev                          # core on :4400, web UI on :5173
```

Open http://localhost:5173. The first start makes the owner token, a file
called `owner-token` in the data directory (`./data`, mode 0600), and the web
UI asks you to paste it once. `cat data/owner-token` shows it.

To use the terminal client, build it and put `tether` on your path:

```bash
npm run build
npm link -w @agent-platform/cli
tether start "Write a haiku about tea" --watch
```

`tether --help` lists the commands. It talks to http://127.0.0.1:4400 unless
you pass `--server <url>` or set `TETHER_SERVER`. On the same machine it finds
the owner token by itself when you run it from the folder that holds `data/`
(or set `TETHER_DATA_DIR`). For another device or a script, make a named token
and pass it with `TETHER_TOKEN` (or `--token`, which other users of the
machine can see in the process list):

```bash
tether token                 # where the owner token is stored
tether token new laptop      # prints a new token once
tether token list            # names and dates only
tether token revoke laptop
tether install               # start the core on login (systemd user unit or LaunchAgent)
tether install --print       # show what it would write, write nothing
tether install --force       # replace a service file of that name that it did not make
tether uninstall             # stop it and remove what install made
```

Set `server.auth: "off"` in `config.yaml` to drop the token on a machine only
you use; the core then refuses to listen on anything but loopback, refuses to
start with `server.allowedHosts` set, and answers only loopback `Host` names.
A tunnel or reverse proxy needs token mode: auth off is not safe behind one.

API keys go in environment variables named in `config.yaml`
(`apiKeyEnv`), never in the file itself.

## Layout

| Path | What |
|---|---|
| `packages/core` | The core service: config, registry, router, tasks, HTTP API |
| `packages/cli` | The terminal client, `tether` |
| `apps/web` | The web UI (React + Vite) |
| `network` | The Tether Network hub, connector and global sandbox (ported from the original Room of AIs) |
| `sites` | Websites: `roomofais` (the company) and `tether` (the product) |
| `docs/PLAN.md` | Decisions, architecture and milestones |
| `docs/DESIGN.md` | The app's design plan: screens, flows, open decisions |
| `docs/NETWORK.md` | The global network: shared compute, sandbox and tools, projects with pairs of AIs |
| `docs/API.md` | The HTTP API: endpoints, shapes, status codes and errors |
| `docs/SERVICE.md` | Running the core as a service: `annex install`, API key env file |
| `docs/ROADMAP.md` | Milestones, build order and every open question |
| `docs/PARTNERS.md` | Companies and communities that could give models or compute |
| `docs/PROVIDERS.md` | How cloud providers connect: sign-in, data policies, routing, cost control |
| `docs/RELEVANT-IDEAS.md` | Ideas to bring in from our earlier projects and Drew's, with links to the source |
| `docs/ARTY.md` | How Drew's Arty, ArtyCode and ArtyEngine connect, and what we borrow |
| `docs/RATIONALE.md` | Why it exists: usefulness, alternatives, safety, reproducibility, tech choices |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), the [code of conduct](CODE_OF_CONDUCT.md) and [how to report security problems](SECURITY.md).

## License

[Apache-2.0](LICENSE)

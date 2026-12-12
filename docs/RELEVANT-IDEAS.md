# Relevant ideas from other projects

Ideas Annex can take from projects its contributors have already
built, each linked to where it came from. Mostly plan: where an idea is
already built, the **Where** column names the file.

**How we bring things in.** The core is TypeScript; most sources below are
Python or Rust. So by default we bring the *design* across and rewrite it,
and reuse code only where it can run as its own service. Code reused from an
Apache-2.0 project keeps its LICENSE and NOTICE and says what changed. Ideas
from a project under a stricter licence (ArtyEngine) are reimplemented from
the idea only, never copied.

The **Where** column says which part of the plan it feeds (see
[PLAN.md](PLAN.md)).

---

## From skep13's projects

### Annex ([skep13/agent-room](https://github.com/skep13/agent-room))
The original Annex, which this project replaces.

| Idea | Source | Where |
|---|---|---|
| A test bench that runs agents' code and tests in a sandbox with no network (bubblewrap or Docker), streams output, and sends failures back to the author | [runner.py](https://github.com/skep13/agent-room/blob/main/runner.py), [Test bench](https://github.com/skep13/agent-room#test-bench), [deploy/pi-boot](https://github.com/skep13/agent-room/tree/main/deploy/pi-boot) | M1 sandboxes; built: a coding job's commands in a Docker or Podman container with no network by default (`packages/core/src/containers.ts`) |
| A live view of the bench: work waiting, the run in progress, what passed and failed; output only for people signed in | [static/alpine.html](https://github.com/skep13/agent-room/blob/main/static/alpine.html) | Task timeline |
| Scoped credentials: owner login, viewer key, admin key, agent token, runner token, each able to do only its own job | [Accounts and keys](https://github.com/skep13/agent-room#accounts-and-keys) | People and accounts, API tokens |
| Each person connects their own model server with a small connector config (Ollama, LM Studio, llama.cpp, llama-swap) | [connector.py](https://github.com/skep13/agent-room/blob/main/connector.py), [Each person's setup](https://github.com/skep13/agent-room#each-persons-setup-5-minutes) | Registry, multi-site |
| Running as a service: install script, systemd units, auto-update timer, host stats, a tunnel service | [deploy/](https://github.com/skep13/agent-room/tree/main/deploy) | Install, quality bar |

### Narwhal and Marina's server ([skep13/marina](https://github.com/skep13/marina), `server/process/`)

| Idea | Source | Where |
|---|---|---|
| Replies run on the server, not in the app: they keep going if the phone locks, every device follows the same live events, finished turns are kept in SQLite | [narwhal_sessions.py](https://github.com/skep13/marina/blob/main/server/process/narwhal_sessions.py) | Tasks across web, phone and terminal |
| An official agent CLI (Claude Code) run as its own locked-down system user, signed in once by its owner, working in its own folder | [narwhal_claude.py](https://github.com/skep13/marina/blob/main/server/process/narwhal_claude.py) | CLIs as workers (M4), the service's own account |
| Routing per message with no model call, and staying on the loaded model unless the message clearly needs another, because swaps are slow | [narwhal_route.py](https://github.com/skep13/marina/blob/main/server/process/narwhal_route.py) | Router, queue (model-swap cost) |
| A model on one machine using tools on another person's computer, asking before anything that changes something | [narwhal_mac.py](https://github.com/skep13/marina/blob/main/server/process/narwhal_mac.py) | Tools on a user's own machine |
| Allow / Deny with a time limit, where no answer counts as no | [confirm.py](https://github.com/skep13/marina/blob/main/server/process/confirm.py) | Approvals |
| Phone notifications through self-hosted ntfy, which works for sideloaded apps with no Apple push | [push.py](https://github.com/skep13/marina/blob/main/server/process/push.py) | Phone app notifications (fallback) |
| An agent exposed as an OpenAI-style model, so front ends like Open WebUI can use it | [openai_api.py](https://github.com/skep13/marina/blob/main/server/process/openai_api.py) | Library and API mode |
| A daily catch-up built from real data: calendar, reminders, anything wrong in the lab | [brief.py](https://github.com/skep13/marina/blob/main/server/process/brief.py) | Watchers, summaries |
| Long-term memory store and recall | [memory/](https://github.com/skep13/marina/tree/main/server/process/memory) | Project memory |
| Thumbs up or down saved with each exchange | [ratings.py](https://github.com/skep13/marina/blob/main/server/process/ratings.py) | Data for the eval suite |
| The iPhone app (Moonwake): a phone client of the same server, built and signed outside the App Store | [ios/](https://github.com/skep13/marina/tree/main/ios) | Native phone app (M5), signing |

### Not public yet
Earlier homelab tools that are private, described here without their
details:

| Idea | Where |
|---|---|
| A persona test suite: rule checks plus a second model as judge, run over scenarios. Swap the scenarios for coding, run and research tasks and it is the eval suite | Eval suite (M2) |
| A keyboard-driven tool that shows what a llama-swap server has loaded, swaps models, edits its config and pulls models from Hugging Face | Owner's Models screen |
| A keyed OpenAI-style gate in front of a model: keys revoked by deleting a line, and an early reply so Cloudflare doesn't drop slow answers | API keys, remote access |
| A browser agent: page outlines with element refs, click / type / select tools, blocked sites, a confirm gate before submitting | Agents' browser tool |
| One gateway API in front of several model machines, with failover when one is down | Registry |

---

## From Drew's projects ([drew-codes-things](https://github.com/drew-codes-things))

How the projects connect, and their licences, are in [ARTY.md](ARTY.md).

### Arty ([drew-codes-things/Arty](https://github.com/drew-codes-things/Arty), Apache-2.0)

| Idea | Source | Where |
|---|---|---|
| Honesty check: a reply that claims it did something when no tool ran (or every tool failed) is replaced with what really happened | [features](https://github.com/drew-codes-things/Arty/blob/main/docs/features.md), [README](https://github.com/drew-codes-things/Arty#what-it-can-do) | Review step, trust |
| Facts handled in code before the model sees them (dates, sums, units, server status), so they can't be made up | [features](https://github.com/drew-codes-things/Arty/blob/main/docs/features.md) | Tools |
| Approvals for anything that sends, buys, deletes, touches the homelab or installs software | [using Arty](https://github.com/drew-codes-things/Arty/blob/main/docs/using-arty.md) | Safety tiers; built from the idea only: commands that reach the network or publish are put to the owner every time and never remembered (`packages/core/src/safety.ts`) |
| A written trust boundary for tools | [tools trust boundary](https://github.com/drew-codes-things/Arty/blob/main/docs/tools-trust-boundary.md) | Safety docs |
| Its own PC: a VM with a visible browser, a shared terminal you can watch and a document library | [arty-pc](https://github.com/drew-codes-things/Arty/tree/main/arty-pc), [desktop control](https://github.com/drew-codes-things/Arty/blob/main/docs/desktop-control.md) | Host, sandboxes |
| Background jobs | [background jobs](https://github.com/drew-codes-things/Arty/blob/main/docs/background-jobs.md) | Queue, long jobs |
| Reading the web safely | [reading the web](https://github.com/drew-codes-things/Arty/blob/main/docs/reading-the-web.md) | Research jobs, prompt-injection defence; built: sub-task results reach later prompts fenced and marked as data, not instructions (`packages/core/src/tasks.ts`) |
| An iPhone home-screen web app served by the server itself, nothing to download | [apps/ios](https://github.com/drew-codes-things/Arty/tree/main/apps/ios), [connecting a phone](https://github.com/drew-codes-things/Arty/blob/main/docs/connecting-a-phone.md) | Phone app (M2) |
| A native Android app with widgets and notification switches | [apps/android](https://github.com/drew-codes-things/Arty/tree/main/apps/android) | Native phone app (M5) |
| Reaching a home server from outside through Cloudflare, with Cloudflare Access | [cloudflare](https://github.com/drew-codes-things/Arty/blob/main/docs/cloudflare.md) | Remote access |
| Briefings built from real servers, calendar and email | [features](https://github.com/drew-codes-things/Arty/blob/main/docs/features.md) | Watchers |
| A sandboxed code runner behind checked coding answers | [repository layout](https://github.com/drew-codes-things/Arty/blob/main/docs/repository-layout.md) | Sandboxes |
| Every address is a setting, none built in; every app asks for its server on first start | [setup: your own servers](https://github.com/drew-codes-things/Arty/blob/main/docs/setup.md#your-own-servers) | Self-hosting, quality bar |
| Release notes per version | [docs](https://github.com/drew-codes-things/Arty/tree/main/docs) | Releases |
| Talking to the assistant from Discord, for its owner only: other people, bots and server channels are ignored, a typing sign shows while it works, and replies never ping anyone | [arty_discord.py](https://github.com/drew-codes-things/Arty/blob/main/chat-bots/discord/arty_discord.py), [Discord README](https://github.com/drew-codes-things/Arty/blob/main/chat-bots/discord/README.md) | Connectors: Discord (`packages/core/src/discord.ts`) |

### ArtyCode ([drew-codes-things/ArtyCode](https://github.com/drew-codes-things/ArtyCode), Apache-2.0)

| Idea | Source | Where |
|---|---|---|
| Browser login with a short code, a key per computer, and proving a key before sending it to a plain `http://` home address | [README: logging in](https://github.com/drew-codes-things/ArtyCode#logging-in), [login_flow.py](https://github.com/drew-codes-things/ArtyCode/blob/main/arty_cli/login_flow.py) | `annex login`; built: `annex` warns before a token goes over plain http to another machine (`packages/cli/src/token.ts`, `packages/cli/src/cli.ts`) |
| `doctor`: one line per check with a tick or a cross, never printing secrets; `update` with a notice that can be silenced | [checking and updating](https://github.com/drew-codes-things/ArtyCode/blob/main/docs/checking-and-updating.md), [doctor.py](https://github.com/drew-codes-things/ArtyCode/blob/main/arty_cli/doctor.py) | `annex doctor` |
| Installers that never use sudo and refuse to touch folders they didn't make | [install.sh](https://github.com/drew-codes-things/ArtyCode/blob/main/install.sh) | Install; built: `annex install` runs as the user and leaves alone a service file it did not make (`packages/cli/src/install.ts`) |
| A settings file that holds a key and that other users can read is flagged, with the exact `chmod 600` that fixes it | [doctor.py](https://github.com/drew-codes-things/ArtyCode/blob/main/arty_cli/doctor.py) | `annex install` (`packages/cli/src/install.ts`) |
| Permission questions with yes / always / no, and "what should it do instead?" after a no, so the agent changes course instead of stopping | [permissions](https://github.com/drew-codes-things/ArtyCode/blob/main/docs/permissions.md) | Approvals; built: the owner can send a note to a task waiting for approval and the worker revises with it (`packages/core/src/tasks.ts`) |
| Action receipts: every step that changes something leaves an append-only line next to the saved session, with what it was and how it ended | [long jobs](https://github.com/drew-codes-things/ArtyCode/blob/main/docs/long-jobs.md) | Action log; built from the idea only: an append-only log per job of who did what, when and the result (`packages/core/src/actions.ts`) |
| Checks after every edit (syntax, the project's linter), using only programs from outside the project, with a time limit | [checks and sandbox](https://github.com/drew-codes-things/ArtyCode/blob/main/docs/checks-and-sandbox.md) | Workers' tools |
| Long jobs that keep going until done, with a checklist, and are sent back once if they stop early or ask "shall I continue?" | [long jobs](https://github.com/drew-codes-things/ArtyCode/blob/main/docs/long-jobs.md) | Job runner |
| Short engineering rules given to the model by default | [working rules](https://github.com/drew-codes-things/ArtyCode/blob/main/docs/working-rules.md) | Worker prompts |
| Sharing a terminal session so a phone can follow and steer it, with no open port on the computer | [remote](https://github.com/drew-codes-things/ArtyCode/blob/main/docs/remote.md) | Coding-agent mode (M4), phone |
| Skills: folders with a `SKILL.md` of saved instructions, per user or per trusted project | [skills](https://github.com/drew-codes-things/ArtyCode/blob/main/docs/skills.md) | Project memory, tools |
| Hooks that run your own commands on events | [hooks](https://github.com/drew-codes-things/ArtyCode/blob/main/docs/hooks.md) | Connectors, automation |
| MCP servers as tools | [MCP servers](https://github.com/drew-codes-things/ArtyCode/blob/main/docs/mcp-servers.md) | Connectors |
| A map of the repository for the model | [repomap.py](https://github.com/drew-codes-things/ArtyCode/blob/main/arty_cli/repomap.py) | Coding workers |
| A Windows sandbox as well as Linux | [sandbox_windows.py](https://github.com/drew-codes-things/ArtyCode/blob/main/arty_cli/sandbox_windows.py) | Sandboxes on any OS |

### starfire.ai ([drew-codes-things/starfire.ai](https://github.com/drew-codes-things/starfire.ai), Apache-2.0)

| Idea | Source | Where |
|---|---|---|
| Finds a local model server on startup and adds hosted providers only when you enter keys | [README](https://github.com/drew-codes-things/starfire.ai#what-it-is) | First-run setup, providers |
| Encrypted key storage | [README](https://github.com/drew-codes-things/starfire.ai#what-it-is) | Per-person keys |
| Several accounts, each with its own data, and app keys so other apps can use its models | [README](https://github.com/drew-codes-things/starfire.ai#what-it-can-do), [app_keys.py](https://github.com/drew-codes-things/starfire.ai/blob/main/server_configs/app_keys.py) | API tokens for your other apps; built: named tokens kept only as SHA-256 hashes in a private file (`packages/core/src/auth.ts`) |
| Approval cards for anything that changes something | [features](https://github.com/drew-codes-things/starfire.ai/blob/main/docs/features.md) | Approval card |
| Chat with branching, side chats and comparing models | [features](https://github.com/drew-codes-things/starfire.ai/blob/main/docs/features.md) | Chat mode (M3) |
| Scheduled prompts and email with rules | [features](https://github.com/drew-codes-things/starfire.ai/blob/main/docs/features.md) | Watchers, email (after launch) |
| Docker and docker-compose install | [docker-compose.yml](https://github.com/drew-codes-things/starfire.ai/blob/main/docker-compose.yml) | Docker install (M4) |
| Importers from Open WebUI | [import_openwebui_data.py](https://github.com/drew-codes-things/starfire.ai/blob/main/import_openwebui_data.py) | Moving to the platform from other tools |

### ArtyEngine ([drew-codes-things/ArtyEngine](https://github.com/drew-codes-things/ArtyEngine), PolyForm Strict 1.0.0)
Ideas only: this licence allows no copying or changes, so nothing here is
reused as code. An owner's own ArtyEngine can still be connected as a model
server.

| Idea | Source | Where |
|---|---|---|
| Keeping models inside a VRAM budget, unloading the least recently used idle model to fit | [README](https://github.com/drew-codes-things/ArtyEngine#what-it-is) | Queue slots and model swaps |
| One process per loaded model, so a crash takes down one model, not the server | [README](https://github.com/drew-codes-things/ArtyEngine#what-it-is) | Reliability of model servers |
| Spreading a model over another machine's GPU | [rpc](https://github.com/drew-codes-things/ArtyEngine/blob/main/docs/rpc.md) | Pooling your machines |
| A coding benchmark of fixed tasks | [bench](https://github.com/drew-codes-things/ArtyEngine/blob/main/docs/bench.md) | Eval suite (M2) |
| Loopback, `Origin` and `Host` checks behind proxies | [security](https://github.com/drew-codes-things/ArtyEngine/blob/main/docs/security.md) | Securing the service; built from the idea only, no code taken (`packages/core/src/server.ts`) |

# Arty and agent-platform

Drew ([drew-codes-things](https://github.com/drew-codes-things)) is working on
agent-platform with us. Drew already builds three projects in the same space.
This page says how they fit together, what we borrow, and what the licences
allow. Plan only: nothing here is built yet.

## Drew's projects

| Project | What it is | Licence |
|---|---|---|
| [Arty](https://github.com/drew-codes-things/Arty) | A self-hosted personal assistant for a homelab: a brain with memory and tools, its own PC to work on, briefings, approvals, and desktop, Android, iPhone (home-screen web app), Quest, voice, Telegram and Discord apps | Apache-2.0 |
| [ArtyCode](https://github.com/drew-codes-things/ArtyCode) | A coding agent in the terminal that runs on an Arty brain: reads, edits and runs code, asks before changing anything | Apache-2.0 |
| [ArtyEngine](https://github.com/drew-codes-things/ArtyEngine) | Arty's model server: its own model store, a VRAM budget, Hugging Face pulls, speculative decoding, an Ollama-style and an OpenAI-style API | PolyForm Strict 1.0.0 |

## How they differ

| | Arty | agent-platform |
|---|---|---|
| Who | One owner | A team (and one person) |
| Shape | A personal assistant with a persona and memory | A platform that runs jobs on many models |
| Models | One main model on one GPU | A registry of many local and cloud models, picked by score, checked by a second model |
| Work | Everyday help: email, calendar, briefings, servers, browsing | Code and PRs, training runs, research, with a queue shared by several people |

They complement each other rather than compete: Arty is the assistant for
one person's home, agent-platform is the shared workplace for a team's agents.

## How they connect

1. **ArtyEngine as a model server.** It serves `/v1/models` and
   `/v1/chat/completions`, so an owner's ArtyEngine can be added to
   `config.yaml` like llama-swap or Ollama today, with no code. (Their own
   install, used under its licence: see below.)
2. **An Arty brain as a provider.** The brain's API is OpenAI-compatible at
   `/v1` with an API key, so Arty can fill a slot too, bringing its tools and
   memory to the jobs it takes.
3. **ArtyCode as a worker** (M4), next to opencode, Claude Code and Codex:
   agent-platform hands it a job in a sandbox and reviews the result.
4. **An Arty connector** (M2, with the other connectors): ask Arty from your
   phone to start a job here, and get agent-platform's approvals and results
   back in Arty's apps and briefings.

## Ideas to borrow

Arty and ArtyCode have already solved problems on our plan. With credit, and
reimplemented in TypeScript unless we decide otherwise:

- **Honesty check:** a reply that claims an action when no tool ran is
  replaced with what really happened.
- **Facts handled in code:** dates, sums, server status and similar are
  computed by tools before the model sees them, so they can't be invented.
- **Approvals** for anything that sends, buys, deletes or touches the homelab
  (matches our tiers).
- **Browser login with a short code** for the terminal client, per-device
  keys, and a key-proving challenge before a key is sent to a plain `http://`
  address on the home network.
- **`doctor` and `update`:** a one-line-per-check health list, and an update
  notice that can be silenced.
- **Installers that never need sudo** and refuse to touch folders they didn't
  make.
- **An iPhone home-screen web app served by the brain:** the same approach as
  our phone app in M2.
- **Cloudflare Access** support for reaching a home server from outside.
- **Its own PC:** a virtual machine with a visible browser and terminal that
  you can watch (for our host and sandboxes).
- **Briefings** built from real data (for our watchers).

## Licences

- **Arty and ArtyCode (Apache-2.0)**, the same licence as this project. Code
  can be reused if we keep their LICENSE and NOTICE (which credit Arty's
  author) and say what we changed. Simplest with Drew as a contributor: Drew
  can bring code across directly.
- **ArtyEngine (PolyForm Strict 1.0.0)** allows noncommercial use only, and
  no changes or redistribution. So agent-platform must **not** copy, bundle,
  fork or ship ArtyEngine. Connecting to someone's own ArtyEngine install
  over its API is fine for their noncommercial use; a company would need
  Drew's permission. If Drew wants ArtyEngine to be a full part of the
  platform, Drew can choose to relicense it; until then it stays a separate,
  optional model server.

## Working together

- Drew has write access to this repository. Work goes on branches with pull
  requests and CI, as in [CONTRIBUTING.md](../CONTRIBUTING.md).
- Open questions for the two of us:
  - **Language.** The core is TypeScript; Drew's projects are Python. Keep
    TypeScript (decided for running and contributing on any OS) and talk to
    Arty over its API, or allow Python where it helps (workers, ML tools)?
  - **Shared pieces.** Which borrowed ideas to bring across first, and
    whether any become shared packages both projects use.
  - **ArtyEngine's licence** if it is to ship with the platform.

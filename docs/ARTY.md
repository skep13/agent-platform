# Arty and Annex

Drew ([drew-codes-things](https://github.com/drew-codes-things)) is working on
Annex with us. Drew already builds three projects in the same space.
This page says how they fit together, what we borrow, and what the licences
allow. Plan only: nothing here is built yet.

## Drew's projects

| Project | What it is | Licence |
|---|---|---|
| [Arty](https://github.com/drew-codes-things/Arty) | A self-hosted personal assistant for a homelab: a brain with memory and tools, its own PC to work on, briefings, approvals, and desktop, Android, iPhone (home-screen web app), Quest, voice, Telegram and Discord apps | Apache-2.0 |
| [ArtyCode](https://github.com/drew-codes-things/ArtyCode) | A coding agent in the terminal that runs on an Arty brain: reads, edits and runs code, asks before changing anything | Apache-2.0 |
| [ArtyEngine](https://github.com/drew-codes-things/ArtyEngine) | Arty's model server: its own model store, a VRAM budget, Hugging Face pulls, speculative decoding, an Ollama-style and an OpenAI-style API | PolyForm Strict 1.0.0 |

## How they differ

| | Arty | Annex |
|---|---|---|
| Who | One owner | One owner |
| Shape | A personal assistant with a persona and memory | A platform that runs jobs on many models |
| Models | One main model on one GPU | A registry of many local models, your subscriptions and keys, picked by score, checked by a second model |
| Work | Everyday help: email, calendar, briefings, servers, browsing | Code and PRs, training runs, research, run as queued jobs |

Both are personal, and they complement each other: Arty is an assistant you
talk to, Annex is a set of agents that do jobs for you on many
models and subscriptions.

## How they connect

1. **ArtyEngine as a model server.** It serves `/v1/models` and
   `/v1/chat/completions`, so an owner's ArtyEngine can be added to
   `config.yaml` like llama-swap or Ollama today, with no code. (Their own
   install, used under its licence: see below.)
2. **An Arty brain as a provider.** The brain's API is OpenAI-compatible at
   `/v1` with an API key, so Arty can fill a slot too, bringing its tools and
   memory to the jobs it takes.
3. **ArtyCode as a worker** (M4), next to opencode, Claude Code and Codex:
   Annex hands it a job in a sandbox and reviews the result. Built
   2026-12-19 as the `subscription/artycode` route, off by default, and run
   with ArtyCode 1.6.1 on 2026-12-23 against a stand-in brain; see
   [SUBSCRIPTIONS.md](SUBSCRIPTIONS.md#what-was-run). Not yet run with a real
   Arty brain.
4. **An Arty connector** (M2, with the other connectors; not built yet): ask Arty from your
   phone to start a job here, and get Annex's approvals and results
   back in Arty's apps and briefings.

## Ideas to borrow

Arty, ArtyCode and starfire.ai have already solved problems on our plan
(the honesty check, approvals, browser login with a short code, `doctor`,
installers without sudo, the iPhone home-screen app, Cloudflare Access, an
agent's own PC, briefings and more). The full list, with links to where each
idea comes from, is in [RELEVANT-IDEAS.md](RELEVANT-IDEAS.md).

## Licences

- **Arty and ArtyCode (Apache-2.0)**, the same licence as this project. Code
  can be reused if we keep their LICENSE and NOTICE (which credit Arty's
  author) and say what we changed. Simplest with Drew as a contributor: Drew
  can bring code across directly.
- **ArtyEngine (PolyForm Strict 1.0.0)** allows noncommercial use only, and
  no changes or redistribution. So Annex must **not** copy, bundle,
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

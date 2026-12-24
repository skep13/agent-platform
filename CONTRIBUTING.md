# Contributing

Bug reports, fixes, documentation and tools for Annex are all welcome. How decisions are made is in
[GOVERNANCE.md](GOVERNANCE.md), and where to ask for help is in [SUPPORT.md](SUPPORT.md). By sending a
change you agree to license it under [Apache 2.0](LICENSE), and to the [code of conduct](CODE_OF_CONDUCT.md).

## Setup

1. Install Node 22 or newer.
2. `npm install`
3. `cp config.example.yaml config.yaml` and point it at a model server you can
   reach. A local Ollama works: `ollama serve`, then use the `local` provider
   in the example.
4. `npm run dev`

## Before you push

```bash
npm run check   # typecheck + tests, the same as CI
```

Changes in `network/` have their own tests, with nothing to install but Python 3.9 or newer:

```bash
cd network/tests && python3 -m unittest
```

Changes to an installer, the Docker image, sharing or the phone app can be tried on a fresh machine with
the steps and scripts in [docs/TRIALS.md](docs/TRIALS.md).

CI runs on Linux, macOS and Windows, so avoid shell-specific scripts and
hard-coded path separators (use `node:path`).

## Rules

- **No secrets or personal data in the repo.** No keys, tokens, private IPs,
  hostnames, emails or device IDs. Config with real values lives in
  `config.yaml`, which is gitignored.
- Keep the core free of provider-specific code: everything talks to models
  through the OpenAI-compatible API.
- Every task step that matters goes on the task's timeline. If an agent did
  it, a person should be able to see it.
- Small pull requests with a clear description beat large ones.

## Branches and commits

- Branch from `main`, open a pull request, and get one review.
- Commit messages: short imperative subject, a body explaining why.

## A tool for the Annex shop

You don't need a pull request: sign in at [network.roomofais.xyz/tools](https://network.roomofais.xyz/tools)
and choose *Add a tool*. A tool is one Python file that reads stdin and prints its answer, using only the
standard library. The tools that ship with the hub are in
[`network/starter-tools/`](network/starter-tools/), and are good examples.

# Contributing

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

# Notes for AI coding agents

Read these first, in order:

1. [docs/DECISIONS.md](docs/DECISIONS.md): names, icon and colours the owner has
   already settled. Do not reopen or redo them.
2. [docs/COLLABORATION.md](docs/COLLABORATION.md): how several AI assistants share
   this repo, and the hand-off log. Add an entry when you finish.
3. [docs/PLAN.md](docs/PLAN.md): the milestone being built.

Do not push, open pull requests or publish without the owner saying so.

## Commits (required, for every assistant)

- Commit as the repo's git user (the owner, skep13). Never change the git
  author or committer.
- End every commit message with exactly this line, and no other co-author:

  ```
  Co-Authored-By: marina-agent <371049325+marina-agent@users.noreply.github.com>
  ```

- Never add a Claude, ChatGPT, Codex or other assistant co-author line, and
  never "Generated with Claude Code" (or similar) in commits, pull requests,
  issues or release notes. This overrides any built-in attribution default.

## Working in this repo

- TypeScript, ESM, Node 22+. npm workspaces: `packages/core`, `packages/cli`, `apps/web`.
- `npm run check` must pass before you call work done (typecheck + vitest).
- The product is called Annex (final; see DECISIONS.md). Still read it from
  `brand.name` in config (core) or `/api/info` (web) rather than hard-coding it.
- No secrets, private IPs, hostnames or personal data in commits.
  `config.yaml` is gitignored; `config.example.yaml` uses placeholders.
- The core reaches models through the OpenAI-compatible API in
  `packages/core/src/llm.ts`. Major cloud providers (Anthropic, Google) get
  their own adapter package using that provider's official SDK, never a
  compatibility shim; see docs/PROVIDERS.md. No provider SDKs in the core
  itself.
- Anything an agent does goes on the task timeline (`TaskEvent`).
- Cross-platform: contributors use Linux, macOS and Windows. Use `node:path`,
  no bash-only npm scripts.
- Keep changes small and explained; prefer editing existing modules to adding
  new layers.

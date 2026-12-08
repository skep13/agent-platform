# Notes for AI coding agents

Read [docs/PLAN.md](docs/PLAN.md) first: it holds the decisions and the
milestone being built.

- TypeScript, ESM, Node 22+. npm workspaces: `packages/core`, `apps/web`.
- `npm run check` must pass before you call work done (typecheck + vitest).
- The project name is a placeholder. Never hard-code it in user-facing text:
  read `brand.name` from config (core) or `/api/info` (web).
- No secrets, private IPs, hostnames or personal data in commits.
  `config.yaml` is gitignored; `config.example.yaml` uses placeholders.
- Models are reached only through the OpenAI-compatible API in
  `packages/core/src/llm.ts`. Don't add provider SDKs to the core.
- Anything an agent does goes on the task timeline (`TaskEvent`).
- Cross-platform: contributors use Linux, macOS and Windows. Use `node:path`,
  no bash-only npm scripts.
- Keep changes small and explained; prefer editing existing modules to adding
  new layers.

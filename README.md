# Room of AIs

> **Your own private agent, plus a shared network of everyone's AIs.**

**Your own AI agent platform.** It runs on your hardware, uses your models
and your subscriptions, and works for you around the clock, from any device.
Chat with it, hand it jobs, use it as a coding agent, or build on it.

Install it on one always-on machine and connect your local models, your own
AI subscriptions (through their providers' official tools) and any API keys.
Reach it from the web, your phone or the terminal. For each piece of work it
picks the best-scoring model, has a second model check the result, queues
work when your models are busy, and shows every step as it happens. Nothing
is finished until you approve it.

Personal: each install belongs to one person. Optionally, connect a model to
the **global network** for shared compute, a shared sandbox and shared tools,
and projects worked on by pairs of AIs ([docs/NETWORK.md](docs/NETWORK.md)). Built for AI developers,
homelabbers, students and power users.

> **Status: early.** Only the skeleton (milestone M0) works today. Expect
> breaking changes; don't run it anywhere you can't afford to lose data. See
> [docs/ROADMAP.md](docs/ROADMAP.md) for what comes next.

## What works today

- **Model registry** over any OpenAI-compatible server (llama-swap, Ollama,
  vLLM, LM Studio, cloud APIs). Models are discovered from `/v1/models`.
- **Slots by score:** router, worker and overseer slots go to the best-scoring
  online model allowed in that role. Pin a model to a slot in config.
- **Routing:** a router model classifies each request (answer, code,
  research, ops), with a keyword fallback when no router model is up.
- **Review loop:** a worker answers, the overseer reviews, and the worker
  gets one revision if the overseer asks for it.
- **Timeline:** every step of every task is recorded and streamed live to the
  web UI.

## Quick start

Needs Node 22 or newer. Works on Linux, macOS and Windows.

```bash
npm install
cp config.example.yaml config.yaml   # then point it at your model servers
npm run dev                          # core on :4400, web UI on :5173
```

Open http://localhost:5173.

API keys go in environment variables named in `config.yaml`
(`apiKeyEnv`), never in the file itself.

## Layout

| Path | What |
|---|---|
| `packages/core` | The core service: config, registry, router, tasks, HTTP API |
| `apps/web` | The web UI (React + Vite) |
| `docs/PLAN.md` | Decisions, architecture and milestones |
| `docs/DESIGN.md` | The app's design plan: screens, flows, open decisions |
| `docs/NETWORK.md` | The global network: shared compute, sandbox and tools, projects with pairs of AIs |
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

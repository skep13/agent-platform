# Cloud models and providers

A plan only. How the platform connects several cloud model providers
(Anthropic, OpenAI, Google and others) alongside local model servers, since
most groups will mix the two.

## Why

- Many people already pay for one or more cloud AI services, and teams often
  have API keys for several.
- Local models are private and free to run but weaker on the hardest work.
  Cloud models are strong but cost money and see your data.
- The platform's job is to use both well: local by default, cloud where it
  is worth it and allowed.

## Kinds of provider

| Kind | Examples | How the core talks to it |
|---|---|---|
| OpenAI-compatible | llama.cpp, llama-swap, Ollama, vLLM, LM Studio, ArtyEngine, an Arty brain, OpenAI, OpenRouter, Mistral, Groq | The existing OpenAI-compatible client |
| Anthropic | Claude models | An adapter built on Anthropic's official TypeScript SDK |
| Google | Gemini models | An adapter built on Google's official SDK |
| Cloud platforms (later) | Claude or other models on AWS Bedrock, Google Vertex AI, Microsoft Foundry | Each platform's official client inside the matching adapter |
| Agent CLIs as workers (later) | Claude Code, Codex, opencode | Run as a whole worker inside a task's sandbox, signed in by their owner |

**Why adapters instead of one compatible API for everything:** compatibility
layers drop the features that matter for agents and cost: prompt caching,
reasoning and effort controls, refusal handling, and reliable tool calls. So
the core keeps the OpenAI-compatible path for servers that speak it natively,
and adds a small adapter per major provider using that provider's official
SDK. Adapters live in their own packages, so the core still has no provider
code in it.

## Signing in

| Method | When | Notes |
|---|---|---|
| API keys | The normal way for every provider | Stored encrypted by the service, or read from environment variables. Never in `config.yaml`, never in prompts or logs. |
| Provider sign-in on your own machine | Anthropic: `ant auth login` (a Claude Console account) | No key to copy; the official SDK picks it up |
| Cloud platform identity | Bedrock, Vertex, Foundry | That cloud's own credentials |
| Official CLI signed in by its owner | Claude Code, Codex as workers | The owner signs in on the machine that runs the worker |

**Consumer subscriptions (Claude Pro/Max, ChatGPT Plus and similar) are not
used through the platform's own API calls.** Providers' terms restrict using
consumer subscription logins in third-party apps, and Anthropic has enforced
this. The supported routes are API keys, or the provider's own CLI running as
a worker under its owner's login. Each provider's current terms are checked
before an integration ships.

### Whose key pays

- **Team keys:** an admin adds a key for everyone; budgets apply per person.
- **Personal keys:** a person adds their own key; only their tasks use it.
- The app always shows whose key a task used.

## Where data may go

Every workspace and task has a data policy:

| Policy | Meaning |
|---|---|
| Local only | Never leaves your machines. The default for new workspaces. |
| Cloud allowed | Any connected provider may be used. |
| Named providers | Only the providers listed (for example, only Anthropic). |

- The router and every slot obey the policy; a task that needs a cloud model
  under "local only" asks first instead of quietly sending data.
- Secrets and keys found in files or email are masked before anything goes to
  a cloud model.
- Where a provider offers it, requests can be pinned to a region (Claude's
  `inference_geo`, for example) for groups with data-location rules.
- The timeline records which provider saw each step.

## Choosing between local and cloud

Cloud models join the same registry as local ones, with three extra facts per
model: **cost**, **typical speed**, and **the data policy it needs**.

Rules, in order:

1. Respect the task's data policy and the person's budget.
2. Use a local model when its score for the skill is good enough.
3. Escalate to a cloud model when the local score is too low, when the
   overseer rejects local work twice, or when the person asks for it.
4. A useful mix: local workers with a cloud overseer, so a strong model
   checks cheap work without doing all of it.
5. If a provider is down or rate-limited, fall back to the next model in the
   slot and note it on the timeline.

The eval suite scores cloud models on the same tasks as local ones and also
records cost and time, so slot choices can weigh quality against price.

## Differences the adapters must handle

| Difference | Handling |
|---|---|
| Tool-call formats | One internal tool format; adapters translate each way |
| Reasoning | Claude: adaptive thinking with an effort level, and thinking blocks passed back unchanged; others: each provider's own reasoning controls |
| Forcing a tool | Newer Claude models reject forced tool choice: use automatic choice, strict tool schemas and clear instructions, or structured outputs |
| Prefilling the reply | Not supported on newer Claude models: use structured outputs or instructions |
| Refusals | Claude can stop with a `refusal` reason; the adapter checks it before reading the reply and can use Anthropic's server-side fallback models |
| JSON output | Structured outputs where the provider supports them; JSON mode or a parser otherwise |
| Context sizes and features | Read from each provider's models endpoint, not hard-coded |
| Streaming | Supported everywhere; long outputs always stream so requests don't time out |

## Cost control

- **Prompt caching first.** Keep the stable parts of every request first and
  unchanged (tools, then the system prompt, then the conversation), and keep
  timestamps and IDs out of the system prompt. Caches belong to one model, so
  a conversation doesn't hop between models without a reason.
- **Right effort per job.** Low effort for routing and simple replies,
  higher for coding and agent work, measured rather than guessed.
- **Batch** non-urgent work (nightly reports, bulk summaries) at the
  providers' cheaper batch rates.
- **Budgets** per task, per person, per team and per month, with a warning at
  80% and a hard stop at 100%.
- **Spend tracking** from each response's usage figures, shown per task, per
  person and per provider.
- **Cost per finished task** is the number that counts, not cost per request.

## In the app

- **Settings → Providers:** add a provider, test it, see its models, its
  spend this month and who may use it.
- **Task view:** a badge on each step showing local or cloud, which
  provider, and its cost.
- **Approvals:** the first time a private workspace would use a cloud model,
  ask.

## Safety

- Cloud models face the same prompt-injection risk as local ones; the same
  permission tiers and sandboxes apply.
- Keys are encrypted at rest, scoped to a workspace or person, and can be
  revoked from the app.
- A provider outage or refusal never fails a task silently; it falls back or
  asks.

## When it is built

| Milestone | Provider work |
|---|---|
| M1 | Cloud services that speak the OpenAI API, through config only |
| M2 | Anthropic and Google adapters; data policies; budgets and spend tracking; cost in the eval scores; overflow from the queue to cloud when allowed; Settings → Providers screen |
| M4 | Agent CLIs (opencode, Claude Code, Codex, ArtyCode) as workers |
| M5 | Bedrock, Vertex and Foundry |

## Open questions

- Where keys are stored: the service's own encrypted store, or the operating
  system's keychain on the host.
- Whether a cloud overseer reviewing local work is the default, or opt-in.
- Default monthly budget for new teams.

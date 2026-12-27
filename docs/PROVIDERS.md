# Cloud models and providers

A plan only. How your install connects cloud models (Anthropic, OpenAI,
Google and others) alongside your local model servers: through your own
subscriptions where the provider allows it, and through API keys.

## Why

- Many people already pay for one or more AI subscriptions (Claude,
  ChatGPT) and some have API keys.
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
| Cloud platforms | Claude or other models on AWS Bedrock, Google Vertex AI, Microsoft Foundry | Each platform's official client inside the matching adapter: AWS's SDK for Bedrock; Google's and Anthropic's for Vertex AI; OpenAI's and Anthropic's for Foundry |
| Agent CLIs as workers | Claude Code, Codex, opencode, ArtyCode | Run as a whole worker inside a task's sandbox, signed in by you |

**Why adapters instead of one compatible API for everything:** compatibility
layers drop the features that matter for agents and cost: prompt caching,
reasoning and effort controls, refusal handling, and reliable tool calls. So
the core keeps the OpenAI-compatible path for servers that speak it natively,
and adds a small adapter per major provider using that provider's official
SDK. Adapters live in their own packages, so the core still has no provider
code in it.

## Your subscriptions

The install is personal, so it can use **your own** subscriptions for **your
own** jobs, but only through routes the provider allows. Providers have
blocked and banned other routes in 2026, so the rules matter more than the
code.

| Provider | Your subscription | How | API key |
|---|---|---|---|
| Anthropic (Claude Pro/Max) | ✅ through your own Claude Code | Anthropic's Claude Code CLI, installed and signed in by you, runs your jobs as a worker, as Narwhal already does. Watch Anthropic's terms for automated (`claude -p`) use on a subscription, which changed several times in 2026. | ✅ API key or `ant auth login` (a Claude Console account) |
| OpenAI (ChatGPT Plus/Pro) | ✅ through "Sign in with ChatGPT" or your Codex CLI | The same sign-in OpenAI's Codex CLI uses, as opencode offers; personal use only. | ✅ |
| Google (Google AI plans) | Not built | Gemini CLI no longer takes personal plans; Google moved them to its Antigravity CLI (`agy`). Read on 2026-12-27, [its terms](https://antigravity.google/terms) allow another app's interface on the unmodified CLI, each person with their own sign-in. They forbid taking the sign-in out of it, using it as a plain model feed and sharing a plan. Free and student plans have low limits. | ✅ AI Studio or Vertex AI |

**Never:**

- logging in to Claude.ai with your Claude subscription from this app
  (Anthropic's terms forbid third-party apps doing this, which is why
  opencode removed it);
- copying subscription tokens out of other apps;
- community plugins that work around a provider's rules;
- using a subscription for anyone else's jobs, even with sharing.

**In the app:** each connected subscription is labelled with its route, its
usage limit and how much is used, and can be switched off at once if the
provider's terms change. Each provider's current terms are checked before an
integration ships.

## Signing in

| Method | When | Notes |
|---|---|---|
| Your subscription | See the table above | Through the provider's own CLI or approved sign-in, never by the app logging in with the subscription itself |
| API keys | Every provider | Stored encrypted by the service, or read from environment variables. Never in `config.yaml`, never in prompts or logs. |
| Provider sign-in on your own machine | Anthropic: `ant auth login` (a Claude Console account) | No key to copy; the official SDK picks it up |
| Cloud platform identity | Bedrock, Vertex, Foundry | That cloud's own credentials, found by its official client; the configuration only names a profile, a variable or a file |

The app always shows which subscription or key each step used.

## Where data may go

Every project and task has a data policy:

| Policy | Meaning |
|---|---|
| Local only | Never leaves your machines. The default for new projects. |
| Cloud allowed | Any connected provider may be used. |
| Named providers | Only the providers listed (for example, only Anthropic). |

- The router and every slot obey the policy; a task that needs a cloud model
  under "local only" asks first instead of quietly sending data.
- Secrets and keys found in files or email are masked before anything goes to
  a cloud model.
- Where a provider offers it, requests can be pinned to a region (Claude's
  `inference_geo`, for example).
- The timeline records which provider saw each step.

Built so far (M2): three levels, `local-only`, `no-training` and `allow`, set
on providers, models, tasks and chats, with an install-wide default
(`dataPolicy`) of `allow`, so existing setups route as before. A project can
set its own level, which its tasks, chats and jobs start from instead of
`dataPolicy`; a new project uses `dataPolicy` unless the owner gives one.
Named providers are a rule next to the level (`providers`, with `allow` or
`forbid`) on a task, chat, scheduled job or project. A local-only task or
chat that no local model can take asks the owner before one named cloud model
gets it. Secrets that can be recognised by their shape or name are masked in
every message to a model that is not `local-only`
([API.md](API.md#secrets-are-masked)). See [API.md](API.md#data-policies) and
[API.md](API.md#projects).

Built so far (M5): `kind: bedrock`, `kind: vertex` and `kind: foundry`, with the
region or resource set by the owner, checked, and shown next to the provider
([CLOUD-MODELS.md](CLOUD-MODELS.md#models-through-aws-bedrock-google-vertex-ai-and-microsoft-foundry)).
Data levels and masking apply to them as to any cloud model. A region is not a
promise about processing: Bedrock's `us.`, `eu.` and `global.` inference profiles,
Vertex AI's `global` and Foundry's global deployments may run in other regions.
Bedrock profiles that may run outside the chosen region's area are not listed
unless `include` names them.

## Choosing between local and cloud

Cloud models join the same registry as local ones, with three extra facts per
model: **cost**, **typical speed**, and **the data policy it needs**.

Rules, in order:

1. Respect the task's data policy, your budget and each subscription's
   usage limit.
2. Use a local model when its score for the skill is good enough.
3. Escalate to a subscription or cloud model when the local score is too
   low, when the overseer rejects local work twice, or when you ask for it.
   Prefer a subscription you already pay for over a paid API key.
4. A useful mix: local workers with a cloud overseer, so a strong model
   checks cheap work without doing all of it.
5. If a provider is down or rate-limited, fall back to the next model in the
   slot and note it on the timeline.

Built so far (M2): rule 5 for tasks. When a worker's or overseer's provider
cannot be reached, is rate-limited or answers with a server error, the task
goes on with the next model it may use, and asks first when only a cloud model
is left for a local-only task ([API.md](API.md#when-a-provider-is-down)). A
chat keeps its model and shows the error.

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
| Images | A message's images go as `image_url` data URLs on OpenAI-compatible servers, base64 `image` blocks (PNG, JPEG, GIF, WebP) to Anthropic, `inlineData` parts to Google (Vertex AI too), image bytes to Bedrock, and `image_url` data URLs to Foundry. Only models marked `vision: true` (on the model or its provider) are sent images; see [API.md](API.md#uploads) |

## Cost control

- **Prompt caching first.** Keep the stable parts of every request first and
  unchanged (tools, then the system prompt, then the conversation), and keep
  timestamps and IDs out of the system prompt. Caches belong to one model, so
  a conversation doesn't hop between models without a reason.
- **Right effort per job.** Low effort for routing and simple replies,
  higher for coding and agent work, measured rather than guessed.
- **Batch** non-urgent work (nightly reports, bulk summaries) at the
  providers' cheaper batch rates.
- **Budgets** per task, per project and per month, with a warning at 80% and
  a hard stop at 100%.
- **Spend tracking** from each response's usage figures, shown per task and
  per provider, plus how much of each subscription's limit is used.
- **Cost per finished task** is the number that counts, not cost per request.

Built so far (M2): a usage ledger from the providers' own usage figures
(unknown cost stays unknown), monthly and daily spend and token limits
overall, per provider and per named token, warnings and hard stops that fall
back to free models or refuse, and budgets per project and per task. No
limits are set by default. The Anthropic, Google, Bedrock, Vertex AI and Foundry adapters
report tokens but no cost, so set a `price` on them. See [API.md](API.md#budgets-and-spend).

## In the app

- **Settings → Providers:** connect a subscription or add a key, test it,
  see its models, its spend or usage this month, and its route and rules.
- **Task view:** a badge on each step showing local or cloud, which
  provider, and its cost.
- **Approvals:** the first time a local-only project would use a cloud
  model, ask.

## Safety

- Cloud models face the same prompt-injection risk as local ones; the same
  permission tiers and sandboxes apply.
- Keys are encrypted at rest, scoped to a project, and can be revoked from
  the app.
- A provider outage or refusal never fails a task silently; it falls back or
  asks.

## When it is built and open questions

See [ROADMAP.md](ROADMAP.md).

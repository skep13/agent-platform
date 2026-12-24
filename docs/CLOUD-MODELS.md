# Claude and Gemini with an API key

API keys go in environment variables named in `config.yaml` (`apiKeyEnv`), never in the file itself.

## Claude models with an API key

Claude models use `kind: anthropic`, which the core hands to the adapter in
`packages/provider-anthropic` (Anthropic's official TypeScript SDK) instead
of a compatibility endpoint, so tool calls, refusals and prompt caching work
as Anthropic defines them:

```yaml
providers:
  - id: claude
    kind: anthropic
    apiKeyEnv: ANTHROPIC_API_KEY
```

- `baseUrl` may be left out; it defaults to `https://api.anthropic.com`. If
  you give one, leave off `/v1`, since the SDK adds it.
- With `apiKeyEnv` or `apiKeyFile` set, the core reads the key and refuses
  to call the model when it is missing. With neither, the SDK signs in on its
  own (`ANTHROPIC_API_KEY`, or a profile from `ant auth login`).
- Each request asks Anthropic to cache the prompt. `temperature` is not sent:
  the SDK's Messages request has no such setting. A reply that stops with
  `refusal`, or that reaches `max_tokens` part way through a tool call, is
  reported as an error rather than passed on.
- The configured key is pinned on every request, so `ANTHROPIC_CUSTOM_HEADERS`
  cannot swap in another credential. Errors never repeat the server's own
  wording, which could echo a key back: they read like
  `claude/<model>: HTTP 404 not_found_error`, and the SDK's own logging is
  off. A request's time limit covers the whole call: sign-in exchanges,
  retries and a streamed reply included, and a stopped call is cancelled,
  not left running.
- `annex chat` finds an `ANTHROPIC_API_KEY` in the environment and offers it
  through this adapter.
- `annex install --system` and the Docker image have both adapters.
- Thinking blocks go back unchanged between tool turns. They are left out when
  the model, the tools, the instructions or an earlier message changed since,
  because the service refuses them then.
- The service reports tokens but no cost: set a `price` on the provider, or a
  spend limit cannot count it (see [docs/API.md](API.md#budgets-and-spend)).

## Gemini models with an API key

Gemini models use `kind: google`, which the core hands to the adapter in
`packages/provider-google` (Google's official TypeScript SDK,
`@google/genai`) instead of the OpenAI-compatible endpoint. It takes a
Gemini API key from AI Studio:

```yaml
providers:
  - id: gemini
    kind: google
    apiKeyEnv: GEMINI_API_KEY
```

- `baseUrl` may be left out; it defaults to
  `https://generativelanguage.googleapis.com`. If you give one, leave off
  `/v1beta`, since the SDK adds it.
- Set `apiKeyEnv` or `apiKeyFile`: the adapter needs the key from the core
  and does not fall back to `GEMINI_API_KEY` or `GOOGLE_API_KEY` on its own.
  The configured key, address and API version are passed to the SDK
  explicitly, so the SDK's environment variables (`GOOGLE_GEMINI_BASE_URL`,
  `GOOGLE_GENAI_USE_VERTEXAI` and the like) cannot change them.
- System text, JSON mode, streamed text, tool calls and results, and model
  lists (all pages) use Gemini's own API. A tool call that arrives without an
  id gets a stable generated one so its result can be paired with it, and a
  tool call's thought signature is sent back with it on the next turn.
- A reply stopped for safety, recitation or any reason other than a normal
  finish, a reply with no candidates or no content, and a reply that reaches
  `MAX_TOKENS` part way through a tool call are reported as errors rather
  than passed on.
- Errors never repeat the server's own wording: they read like
  `gemini/<model>: HTTP 400 INVALID_ARGUMENT`, and the SDK's own logging is
  off. A request's time limit covers the whole call, retries, a streamed
  reply and every model page included, and a stopped call is cancelled, not
  left running.
- `annex chat` finds a `GEMINI_API_KEY` in the environment and offers it
  through this adapter. A config that names the OpenAI-compatible endpoint
  with the default kind keeps working as before.
- API keys only: no subscription sign-in and no Vertex AI.
- Like the Anthropic adapter, it needs a `price` before a spend limit can
  count it.

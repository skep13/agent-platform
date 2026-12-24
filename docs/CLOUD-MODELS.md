# Models in the cloud: with an API key, or through your cloud account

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
- `annex install --system` and the Docker image have the adapter.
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
- API keys only: no subscription sign-in. For Vertex AI use `kind: vertex`, below.
- Like the Anthropic adapter, it needs a `price` before a spend limit can
  count it.

## Models through AWS Bedrock, Google Vertex AI and Microsoft Foundry

Three more kinds reach models in a cloud account you already have, through that
cloud's official client and with that cloud's own sign-in. Nothing is used until
you add one:

```yaml
providers:
  - id: aws
    kind: bedrock
    region: us-east-1
    # profile: work               # a profile in your AWS configuration
    # apiKeyEnv: MY_BEDROCK_KEY   # or a Bedrock API key; not both
  - id: vertex
    kind: vertex
    project: my-project
    region: global                # or eu, us, europe-west4...
  - id: foundry
    kind: foundry
    resource: my-resource         # https://my-resource.services.ai.azure.com
    include: [my-gpt, claude-prod] # the names of your deployments
    # apiKeyEnv: MY_FOUNDRY_KEY   # otherwise your Microsoft Entra sign-in
```

| Kind | Client | Sign-in, when no key is named |
|---|---|---|
| `bedrock` | AWS SDK for JavaScript (the Converse API), for every model | What the AWS SDK finds: the `AWS_*` variables, `aws login`, `aws sso login`, `~/.aws`, or the role of the machine |
| `vertex` | Google's SDK for Gemini, Anthropic's Vertex client for Claude | Application Default Credentials: `gcloud auth application-default login`, the file named in `GOOGLE_APPLICATION_CREDENTIALS`, or the machine's service account. It takes no key |
| `foundry` | OpenAI's SDK on the resource's `/openai/v1` address, Anthropic's Foundry client for Claude | What Azure Identity finds: `az login`, the `AZURE_*` variables, or a managed identity |

- **Sign-ins stay where they are.** The configuration names a profile, a variable
  or a file. A key written into it is refused, and the message does not repeat
  it. Commands the agent runs do not get the core's `AWS_*`, `GOOGLE_*` and
  `AZURE_*` variables. In the sandbox, the clouds' folders in the home folder,
  the files those variables point at and every `apiKeyFile` are hidden as well.
- **The address comes from the region or the resource**, and both are checked, at
  the start and before each request. `baseUrl` cannot be set for `bedrock` and
  `vertex`; for `foundry` it may be your resource's `services.ai.azure.com` or
  `openai.azure.com` address and nothing else. Variables such as
  `AWS_ENDPOINT_URL` and `OPENAI_BASE_URL` change nothing, and a redirect is not
  followed. No variable adds a header either: `ANTHROPIC_CUSTOM_HEADERS`,
  `OPENAI_CUSTOM_HEADERS` and `GOOGLE_CLOUD_QUOTA_PROJECT` are not used for these
  kinds. A quota project written in the Google credentials file is still sent.
- **FIPS addresses are not supported, and asking for them stops the provider.**
  When `AWS_USE_FIPS_ENDPOINT` is `true`, or `use_fips_endpoint` is in the AWS
  profile in use, a `bedrock` provider lists no models and sends nothing. The error
  names the setting and where it was found. If you must use FIPS, remove the
  provider; if not, turn the setting off. `AWS_USE_FIPS_ENDPOINT=false` overrides
  a profile, as in AWS's own tools.
- **Dual-stack addresses are not used.** `AWS_USE_DUALSTACK_ENDPOINT` and
  `use_dualstack_endpoint` in a profile change nothing: calls go to the region's
  usual address. `annex doctor` says so for the variable, but not for a profile.
- **Not supported:** the AWS regions in China, sovereign Azure clouds, private
  endpoints and gateways.
- **Where your text is processed.** A Bedrock model whose name starts with `us.`,
  `eu.` or `global.` is an inference profile, and AWS may run it in other regions
  than the one you set. `global` on Vertex AI is any region too. A Foundry
  deployment of a global type does the same. Choose the name, the region or the
  deployment type to match what you need.
- **Which client.** On `vertex` and `foundry` a model with `claude` in its name
  goes to Anthropic's client and any other to Google's or OpenAI's. Keep `claude`
  in the name of a Claude deployment on Foundry.
- **The model list.** Bedrock lists the text models and inference profiles of the
  region, whether or not your account may use each. Profiles that may run outside
  the region's area are left out: with `eu-west-1` only those that stay in `eu-`
  regions are listed, so no `global.` or `us.` one is picked for you. To use one,
  name it in `include`, which then has to name every model you want. The area is
  the first part of the region's name, so `ap-` covers all of Asia Pacific. Vertex
  AI lists Google's Gemini chat models; name Claude models in `include`. Foundry lists nothing to a
  model client, so `include` is required. With `include` only the sign-in is
  checked: a name with a mistake shows up when it is first used. A key you name,
  and any AWS sign-in, is then only found, not tried: `annex doctor` says so and
  marks it neither good nor bad.
- **The same rules as other cloud models:** data levels, masking of secrets,
  budgets, `vision: true` for images, and stop. They send tokens but no cost, so
  set a `price` before a spend limit can count them. Prompt caching is asked for
  on Claude; the others cache by their own rules.
- `temperature` is not sent to Claude on any of them, nor to any Foundry model,
  since many refuse it. Foundry models are given `max_completion_tokens`.
- The Models panel and `annex doctor` show the cloud, the region or resource, the
  sign-in used and, when it does not work, what to do. Errors never repeat the
  service's own words.
- `annex install --system` and the Docker image have these adapters, but not your
  own sign-in: see [docs/SERVICE.md](SERVICE.md#cloud-sign-ins).

None of this has been used with a real AWS, Google Cloud or Azure account yet. It
is tested with the real clients against a local stand-in server.

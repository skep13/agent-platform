# @agent-platform/registry

The list of models: which providers there are, what each model may do, how well it scores, and which one
fills a slot. It has no dependencies and does no network or file access of its own: you pass in the function
that lists a provider's models.

```js
import { mayReceive, Registry } from "@agent-platform/registry";

const settings = {
  providers: [
    { id: "home", baseUrl: "http://127.0.0.1:11434/v1", data: "local-only" },
    { id: "cloud", baseUrl: "https://models.example.com/v1", data: "no-training" },
  ],
  models: {
    "home/small": { roles: ["router"] },
    "home/coder": { scores: { code: 0.7 } },
    "cloud/large": { score: 0.9 },
  },
  slots: {},
};
const served = { home: ["small", "coder"], cloud: ["large"] };

const registry = new Registry(settings, { listModels: async (provider) => served[provider.id] });
await registry.refresh();

console.log("best for code:", registry.pick("worker", "code").id);

const barred = registry.list().filter((model) => !mayReceive(model.data, "local-only")).map((model) => model.id);
console.log("for a local-only job:", registry.pick("worker", "code", barred).id);
```

It prints:

```text
best for code: cloud/large
for a local-only job: home/coder
```

## What it does

- `new Registry(settings, sources)`. `settings` has `providers`, `models` (keyed `provider/model`) and `slots`
  (a model pinned to a role). `sources.listModels` is required. `sources.evalScores` gives measured scores,
  used only for a skill you left unscored. `sources.subscriptionModels` adds models that are not served by a
  provider.
- `refresh()` asks every provider. One that fails is marked offline, and `providers()` says why.
- `pick(role, skill, exclude)` gives the pinned model if it is online, else the best-scoring online model for
  the skill, or `undefined`.
- Roles are `router`, `worker` and `overseer`. Skills are `answer`, `code`, `research` and `ops`.

## Data levels

Every model is `local-only`, `no-training` or `allow`. One you did not mark counts as `allow`, the level only
the least strict jobs may use. `mayReceive(modelLevel, jobLevel)` and `providerRefusal(rule, model)` are the
rules. `pick` does not know which job it is for, so **you** must pass the barred models as `exclude`, as above,
and check again before sending.

Models from the provider `subscription` are picked only by `pickTaskWorker(skill, true)`, and only for code.

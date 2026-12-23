# @agent-platform/router

Decides what kind of work a request is: `answer`, `code`, `research` or `ops`. It asks the model in the
registry's `router` slot, and falls back to keywords when there is none, it fails, or its reply can't be read.
It needs only `@agent-platform/registry`. You pass in the function that calls a model.

```js
import { Registry } from "@agent-platform/registry";
import { route } from "@agent-platform/router";

const registry = new Registry(
  {
    providers: [{ id: "home", baseUrl: "http://127.0.0.1:11434/v1" }],
    models: { "home/small": { roles: ["router"] }, "home/coder": { skills: ["code"] } },
    slots: {},
  },
  { listModels: async () => ["small", "coder"] },
);
await registry.refresh();

const chat = async ({ model }) => `{"skill": "code", "reason": "${model} saw a failing test"}`;
const routed = await route("The login test fails, please fix it", registry, chat);
console.log(routed.skill, "by", routed.by, "because", routed.reason);
console.log("worker:", registry.pick("worker", routed.skill).id);

const offline = async () => {
  throw new Error("connection refused");
};
const fallback = await route("Restart the web server", registry, offline);
console.log(fallback.skill, "by", fallback.by);
```

It prints:

```text
code by home/small because small saw a failing test
worker: home/coder
ops by null
```

## What it does

- `route(prompt, registry, chat, signal, exclude)` never throws because of the model: `by` is the model that
  decided, or `null` for keywords, and `reason` says what happened.
- `chat` gets the provider, the model's name and the messages, and gives back the reply's text.
- `keywordRoute(prompt)` and `parseRoute(text)` are the two halves on their own.

The prompt is sent to the router model. The router does not know a job's data level, so pass the models that
job may not use as `exclude`. With every router model excluded, nothing is sent and keywords decide.

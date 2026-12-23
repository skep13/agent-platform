# @agent-platform/agents

The agent loop: a model works with tools until it says it is done or a limit is hit. It retries a busy server,
stops a model that goes round in circles, makes room in long conversations, and reports which checks really
ran. It needs only `@agent-platform/registry`. You pass in the function that calls the model, and the tools.

```js
import { classifyCommand, fail, ok, runAgent } from "@agent-platform/agents";

const runCommand = {
  spec: {
    name: "run_command",
    description: "Run one program.",
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
  },
  async run({ command }, { policy, approve }) {
    const { reason, tier } = classifyCommand(command, policy);
    const allowed = reason === null || (await approve?.({ command, reason, tier })) === true;
    return allowed ? ok("3 passed") : { ...fail("The owner did not approve it."), ran: false };
  },
};

const call = (id, command) => ({ content: "", toolCalls: [{ id, name: "run_command", arguments: JSON.stringify({ command }) }] });
const replies = [call("1", "npm test"), call("2", "git push"), { content: "The tests pass. I could not push.", toolCalls: [] }];

const result = await runAgent({
  provider: { id: "home", baseUrl: "http://127.0.0.1:11434/v1" },
  model: "coder",
  turn: async () => replies.shift(),
  tools: [runCommand],
  task: "Run the tests, then push.",
  root: process.cwd(),
  onStep: (step) => console.log(step.ok ? "ok" : "refused", step.call),
});
console.log(result.stopReason, "after", result.turns, "turns:", result.summary);
```

It prints:

```text
ok run_command npm test
refused run_command git push
finished after 3 turns: The tests pass. I could not push.
```

## What it does

- `runAgent(options)` gives back the conversation, a summary, why it stopped and what was checked. `turn` calls
  your model once. Throw `ToolsUnsupportedError` from it when the model takes no tools, and the loop asks for
  JSON in text instead. Throw `ModelHttpError` with the status, so a passing failure is tried again.
- With no `maxTurns` or `maxMillis` it still stops, after 24 turns or 15 minutes.

## Safety

- **Your tools do the refusing.** The loop hands each tool the `policy`, `approve`, `jail` and `container` it was
  given. A tool that ignores them is not held back by the loop. With no `policy` a tool still gets
  `DEFAULT_COMMAND_POLICY`, and with no `approve` it has nobody to ask, so it must refuse, as above.
- `classifyCommand` says whether a command is on the allowlist, outside it, or reaches the network or publishes.
  It throws for shell syntax and paths outside the folder, which no approval can fix.
- The loop itself refuses any tool call that holds the stand-in for a hidden secret. This can't be turned off.
- `outgoingMessages(model, jobLevel, messages)` hides secrets and leaves out notes a model may not see. The loop
  does not call it: use it inside `turn` before anything leaves the machine. Data levels and budgets are for the
  caller to check there too.

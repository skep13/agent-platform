# Model evaluations

Run `annex eval` to evaluate all online models, or
`annex eval provider/model --skill code` for one model and skill. Skills are
`answer`, `code`, `research` and `ops`. The CLI prints progress followed by
scores, pass counts, model time in milliseconds and provider-reported usage.
Ctrl-C requests a stop. `--json` prints progress records and the final run.
The owner token is required in token mode.

## Scoring and routing

Task set `v1` contains six fixed tasks per skill (24 total). Each task passes
or fails through an exact answer, normalized text, anchored regex, numeric
tolerance, JSON equality or required facts. There is no model judge. JSON
object key order does not matter; extra keys and wrong types fail. Text
normalization folds case, Unicode compatibility forms and whitespace, and
ignores one trailing full stop. A reply wrapped whole in a Markdown code fence
or in single backticks is unwrapped before grading; text outside the fence
fails. Required facts must appear as whole phrases. Answers over 32,768 characters
fail. Tasks returning tool calls fail, and no tool is ever invoked.

A skill score is passed tasks divided by the fixed task count, from 0 to 1.
Failures, provider errors and timeouts count as failures. A stopped or failed
run never changes routing scores. Only completed runs contribute, using the
latest result for each model and skill. Evaluating one skill preserves the
others. A run that loses its service is marked failed on restart; it is not
automatically retried, to avoid unexpected provider charges.

The registry resolves each skill in this order:

1. `models.<id>.scores.<skill>` in config, including zero.
2. `models.<id>.score` in config, including zero.
3. Stored eval score for the current task-set version.
4. Default score 0.5.

Existing role, skill eligibility and pinned-slot rules still apply. Overall
scores without a skill remain config/default values. `/api/models` includes
`scoreSources` for every skill (`config`, `eval` or `default`), plus
`scoreSource` for the overall score. Routing updates when a run finishes and
when the registry refreshes. Cost and time are observations; they do not
automatically change score ranking or implement budget enforcement.

## Storage and execution limits

Runs live in `<dataDir>/evals/<version>/<run-id>.json`, never `config.yaml`.
Snapshots are replaced atomically. Run IDs are generated internally, model
IDs never become paths, and storage refuses symbolic links at its evals and
version directories and result files (the data directory itself may be a
link). A run file that cannot be read or is not a valid run is skipped with a
warning in the service log, so one damaged file never hides the others or the
model list. Protect the data directory from untrusted local writers as for
the rest of the service.
Older versions remain readable with `stale: true` and cannot fill slots.
Every run has a persisted timeline of existing `TaskEvent` records, available
through its progress endpoint. Prompts, model responses and raw provider
errors are not stored. The task identifiers, model IDs, pass/fail outcomes,
usage and aggregate timing are stored.

Only one eval run is accepted at a time. Models run in parallel, and each
task takes a slot at low priority from the same queue as normal tasks, so a
model runs as many eval tasks at once as its queue limit allows
(`tasks.queue.perModel` or its per-model override). Queue aging applies. A
result's `timeMs` is the sum of its tasks' model time. Waiting for a slot does not
consume model time or the per-task timeout. Once dispatched, the default
timeout is 30 seconds, adjustable through the API from 1 to 300,000 ms. A stop
signal cancels waiting and active calls. Owner `POST /api/stop` stops evals too.

A timed-out task counts as failed and the model's other tasks carry on. If a
transport ignores cancellation (its request has not settled 250 ms after the
abort), the runner keeps the queue slot occupied until that request settles
and skips the model's remaining tasks as failures instead of sending more
requests. The
transport must honor the abort signal to free capacity promptly. Other models
can continue. An underlying provider may still incur usage after cancellation;
only usage returned before the timeout is available to record. Partial usage
and pass counts already observed are retained even when a run is stopped.

No model-written code is executed, with or without a sandbox. Code questions
ask for outputs or a fixed corrected line. Research and ops prompts supply
all material. There are no browsing, shell or filesystem tools. The only
network calls are to configured model providers. Starting an eval can incur
those providers' charges; missing tokens or cost stay absent, never estimated
or reported as free. `TurnFn` may return optional `usage`; `ChatFn` may report
it through `onUsage`. The OpenAI-compatible transport maps `prompt_tokens`,
`completion_tokens` and optional `cost` without inventing prices. Cost retains
the provider's units.

## Adding a task

Task data is in `packages/core/src/eval-data/v1/<skill>.json`. Each record has
an immutable unique `id`, `skill`, `prompt` and `grader`. Grader forms are:

| kind | Fields |
|---|---|
| exact | `answer`: string, compared after trimming the reply |
| normalized | `answer`: string, normalized as above |
| numeric | `answer`: number, `tolerance`: nonnegative number |
| json | `value`: complete expected JSON value |
| regex | `pattern`: trusted regular expression, `example`: passing reply |
| facts | `facts`: list of required whole phrases |

Add passing and failing examples to `packages/core/test/evals.test.ts`.
Patterns and expected answers are trusted repository data, never supplied by
API clients. Keep patterns bounded and anchored, and supply all facts needed
in the prompt. Never add execution to a grader.

For any task, prompt, grader or scoring change, copy the data into a new
version directory, change `EVAL_VERSION` and extend tests. Do not modify a
published version in place. The core build copies these data files into its
distribution. These small public tests are a starting signal, not a broad
capability benchmark: memorization, answer wording and supplied-fact grading
limit what a score can establish.

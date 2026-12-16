# Personal subscription workers

Off by default. An owner can enable their own installed, already signed-in
Claude Code or Codex CLI for coding tasks with `tasks.workspace` configured.
Models are `subscription/claude-code` and `subscription/codex-cli`. These are
whole workers in task worktrees, not chat, router or overseer API models.
Model scores and per-skill scores use the existing `models` settings.

```yaml
subscriptions:
  claude-code:
    enabled: false
    command: claude
    args: ["-p", "--input-format", "text", "--permission-mode", "acceptEdits", "--permission-prompts", "none", "--output-format", "text"]
    routeLabel: Claude subscription via Claude Code
    runsPerHour: 4
    runsPerDay: 20
    maxRunTimeMs: 1200000
    maxOutputBytes: 1048576
    allowUnsandboxed: false
  codex-cli:
    enabled: false
    command: codex
    args: ["-a", "never", "exec", "--color", "never", "--sandbox", "workspace-write", "-"]
    routeLabel: ChatGPT subscription via Codex CLI
    runsPerHour: 4
    runsPerDay: 20
    maxRunTimeMs: 1200000
    maxOutputBytes: 1048576
    allowUnsandboxed: false
slots:
  worker: subscription/codex-cli
```

`command` is a program name looked up on PATH, or an absolute path; a relative
path is refused, so a repository cannot plant the program the worker runs. A
CLI that is not installed is refused before a run is counted.

Arguments are individual argv entries, never shell interpolation. By default
no argument names `{task}`, and the task text goes to the CLI on stdin
(`codex exec -` and `claude -p` both read the prompt there). That way task text
can never be read as a CLI option or subcommand, and on Windows it never passes
through cmd.exe quoting or its line length limit. If you do put `{task}` in an
argument, it is replaced literally; an argument that is exactly `{task}` must
come after a `--` argument, or the config is refused. A CLI may still treat a
task that is exactly one of its subcommand names as that subcommand after
`--`, so stdin is the safer choice. Keep the CLI non-interactive and configure
plain final answer output on stdout. Stderr counts toward the shared output cap but is
never saved as an answer or diagnostic. Nonzero exits fail with a generic
message, without leaking CLI diagnostics. No real signed-in job was run to
verify these defaults. CLI help checked on 2026-12-16: `codex-cli 0.174.0`
(`codex --help`, `codex exec --help`) and `Claude Code 2.1.348`
(`claude --help`). From that help: `codex -a never` never asks for approval,
`exec` runs without the TUI, `--sandbox workspace-write` keeps Codex's own
sandbox on, and `-` reads the prompt from stdin; `claude -p` prints without the
TUI, `--input-format text` (only with `--print`) is the plain text input
format, and `--permission-prompts none` denies anything that would prompt.
Codex's help says outright that it reads the prompt from stdin; for Claude
Code, reading the prompt from stdin with `-p` is inferred from
`--input-format` and was not run. Recheck flags after upgrading either CLI.

Changing `enabled` in the loaded config is watched every 100 ms. Disabling
kills active runs and removes the route from selection without a restart.
A missing or invalid config disables both routes. Other worker setting changes
require a restart. CLI cancellation, timeout and output overflow terminate the
process tree; a task container is removed too. The owner can also stop a task
through the existing stop flow. Configuration is the off switch, not a prompt.

Runs are reserved synchronously before spawning, including failed starts and
provider refusals. Rolling one-hour and 24-hour counts persist atomically in
`dataDir/subscription-usage.json`. Reaching either local cap prevents selection
until capacity returns. This is a local invocation budget, not a measurement
of provider tokens, credits or remaining subscription entitlement. Use one
core process per data directory. Provider limits still apply independently.
There is no token inspection, usage scraping, retry to evade limits or account
rotation. Exhausted or disabled slot routes fall back to another available
worker. An explicitly requested route is not silently replaced. A CLI failure
after launch fails the task; changes remain available through the diff flow.

`GET /api/models` includes each route's `routeLabel` and `usage`: enabled,
available, hour/day counts, configured caps, max run time, next capacity time
and refusal reason. It retains the endpoint's existing authentication rules.
Task timeline `subscription` events record start, finish, refusal and failure,
with the same route and counts. Final answer and worktree diff go through the
existing review and apply flow. No new sign-in or token endpoint is added.

The general worker slot in `GET /api/info`, `GET /api/models` `slots` and
`annex doctor` shows API models only, because only coding tasks can use a
subscription worker. Chats and `annex-code` cannot use one: a chat that picks
it fails with `No provider "subscription"`, and `annex-code --model` says no
online model has that name.

## What Annex controls, and what it does not

Annex controls: whether a route is on (config, checked every 100 ms), how many
runs start per hour and per day, how long a run may take, how much output it
may print, the environment the CLI starts with, the folder it starts in (the
task's worktree), the jail or container around it, stopping the whole process
tree, and what is shown on the timeline and in `GET /api/models`.

Annex does not control: what the CLI does inside its run (its own tools,
commands and network calls are not on the timeline and not under Annex's
command allowlist), the provider's own usage limits and how much of the plan a
run uses, the CLI's own login, settings and saved credentials, or which model
or billing the CLI picks from its own configuration. With
`allowUnsandboxed: true` it also does not control which of the service
account's files the CLI reads.

In practice: the host jail has no network and a private HOME, and a task
container has no network unless the container setting allows it and no CLI
login. A signed-in CLI therefore cannot reach its provider in either, and runs
there fail (each failed run still counts toward the limits). Today a run
that can reach the provider needs a host with no jail (Windows, or Linux
without bubblewrap) and no task container, plus `allowUnsandboxed: true` for
that route. A jail or container that lets a signed-in CLI through safely is
not built yet.

## Boundaries and login

The core passes only `delegateEnv`'s allowlist, excluding API keys and the
owner token. It never reads, copies, mounts or stores CLI credential files,
performs OAuth, or initiates sign-in. "Sign in with ChatGPT" here means only
the owner's own Codex CLI login, completed separately by the owner.

The same task container settings take precedence over the host jail. The
docker or podman client gets `delegateEnv`'s allowlist plus its own connection
settings (`DOCKER_HOST`, `DOCKER_CONTEXT`, `DOCKER_CONFIG`, `DOCKER_CERT_PATH`,
`DOCKER_TLS_VERIFY`, `CONTAINER_HOST`, `CONTAINER_CONNECTION`,
`CONTAINERS_CONF`, `XDG_RUNTIME_DIR`), never API keys or the owner token, and
the container itself gets only the fixed variables every task container gets.
The task reaches the CLI on stdin (`run -i`). Only the worktree is mounted, `.git` is read-only, network is off unless the existing
container setting permits it, and CPU, memory and process limits apply. The
CLI executable must already exist in the image. No credential directories are
mounted and the container has a temporary HOME, so the owner's host login is
not available inside it. Do not bake subscription credentials into an image.

Without a container, the existing macOS or bubblewrap jail is used. It has a
private HOME, blocks outbound provider traffic, hides protected paths and
makes git metadata read-only. Consequently the host login and normal cloud
CLI operation are not available there. This implementation does not weaken
those rules or manufacture an authenticated sandbox. A usable authenticated
sandbox remains an owner provisioning concern and needs separate verification.

If no jail or container is available, execution is refused unless the owner
sets that route's `allowUnsandboxed: true`. That escape hatch runs as the
service user with its normal file and network access. A worktree separates
changes but is not a security boundary. The CLI can then read the service
user's files and its own saved credentials, and possibly choose API billing
from its own configuration. Environment scrubbing alone cannot prevent this.
Do not enable the escape hatch on an account with files or capabilities the
worker must not access. On Windows it is especially relevant because the
existing host jail is unavailable. Linux process groups and Windows taskkill
handle cancellation; detached processes and external services are outside a
host process tree's guarantee. Prefer an independently provisioned boundary.

Whole CLIs can run commands without going through the core's command allowlist,
approval queue or per-tool timeline. Only `commands` tier tasks are accepted;
read-only, workspace-write and interactive/ask tiers are refused. CLI-native
permissions still apply. The timeline records each CLI run and resulting diff,
not every internal command. Worktree files and stdout can contain secrets; this
feature does not add a content redactor. Review the repository and CLI settings
before letting it send source code to a provider.

## Provider terms

Follow [PROVIDERS.md](PROVIDERS.md)'s subscriptions table and Never list:
Claude subscriptions go through the owner's own Claude Code, ChatGPT through
the owner's own Codex CLI. No Google consumer subscription integration. Never
log in to Claude.ai from this application, copy subscription tokens from
another app, use circumvention plugins, or run someone else's jobs against
the owner's subscription. Named client tokens must belong to the same owner;
this is not a multi-user subscription service.

Checked on 2026-12-16: Anthropic's
[legal and compliance documentation](https://code.claude.com/docs/en/legal-and-compliance)
requires individual native authentication, prohibits intermediating subscription
credentials on behalf of users, and distinguishes ordinary subscription use
from API integrations. Its consumer terms and usage policy still apply.
OpenAI documents [Codex with a ChatGPT plan](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan)
and [individual account use](https://help.openai.com/en/articles/10471989-openai-account-sharing-policy).
These references do not certify every automated workflow as permitted. The
owner must check current terms and plan limits before enabling a route, and
switch it off if the terms change. No credentials or live cloud APIs were used
in development tests.

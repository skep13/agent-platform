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
    args: ["-p", "--input-format", "text", "--permission-mode", "acceptEdits", "--permission-prompts", "none", "--setting-sources", "user", "--strict-mcp-config", "--output-format", "text"]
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

A route that can never start on this machine is listed offline and never
picked: with no host jail and `allowUnsandboxed: false`, its `usage.reason`
says so. That holds even with a task container set up, since a container has
no CLI login either.

If `subscription-usage.json` cannot be read, is not valid, lacks a route's runs
(only opencode's and ArtyCode's may both be missing, as in a file from before
they were routes), or holds a time more than five minutes in the future, the core still starts, both routes stay
offline with a reason naming the file, the core prints the problem at start,
and `annex doctor` shows a failing Subscriptions check. The file is left as
it is: check it, or delete it to reset the counts, then restart.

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

## Only the owner's own jobs

PROVIDERS.md never lets a subscription run anyone else's jobs, so each task
records who created it in `createdBy`: `{ "kind": "owner" }` or
`{ "kind": "named", "name": "<token name>" }`. Only tasks the owner token
created can use a subscription worker:

- `POST /api/tasks` from a named token answers 403 when `model` names a
  subscription worker (`subscription/...`, or a bare name such as
  `codex-cli` that resolves to one), whether the route is on or off.
- A named token's task never gets a subscription worker from the worker slot
  pin, from score ranking or as a fallback; it gets an API worker instead.
  If the task still reaches one (for example a saved task resumed after a
  restart), the run is refused before it is counted.
- `POST /api/tasks/:id/message` from a named token never starts a
  subscription run, even on the owner's own task that a subscription worker
  wrote: the revision goes to an API worker, or the note is refused with 503
  when no API worker is online. Notes from the owner keep the same worker.
- Tasks saved by an earlier version have no `createdBy`. The store had no
  record of who made them, so they count as not the owner's: they can still
  be revised, but only by API workers.

## Settings inside the repository

The CLI starts in the task's worktree, which holds the repository's files and
whatever earlier passes wrote. Repository files must not widen the CLI's own
permissions, and with `-p` Claude Code shows no workspace trust prompt.

- Claude Code: `--setting-sources user` loads settings from the owner's user
  settings only, so `.claude/settings.json` and `.claude/settings.local.json`
  in the worktree (permission rules, hooks) are not read.
  `--strict-mcp-config` uses only MCP servers given with `--mcp-config`
  (none by default), so `.mcp.json` is ignored. Both flags are in Claude Code
  2.1.348's `claude --help`. The config is refused if
  `subscriptions.claude-code.args` drops either of them or lets `project` or
  `local` sources in. Not run against a real Claude Code: whether project
  skills, agents or commands under `.claude/` still load with these flags is
  not verified.
- Codex CLI: its help (codex-cli 0.174.0) says a project `.codex/config.toml`
  can set the sandbox, MCP servers, hooks and model for a trusted project,
  and that project execpolicy `.rules` files exist. No flag skips project
  config alone, so a run is refused before it is counted when the worktree
  has a `.codex` entry at its top; the task falls back to another worker
  unless it named the model. Where Codex looks for project `.rules` files
  was not verified.
- opencode: its config docs say `opencode.json` or `opencode.jsonc` in the
  project, or a `.opencode/` folder, can set MCP servers, plugins, commands
  and permissions, and that the search runs up from the working folder. No
  documented flag skips project config, so a run is refused before it is
  counted when the worktree has any of the three at its top, or a folder above
  it has one. Your home folder is passed over: what is there is your own.
- ArtyCode: its docs say `.arty/settings.json` holds hooks (commands it runs)
  and permission rules, and `.arty/mcp.json` MCP servers. No documented flag
  turns project files off, so a run is refused when the worktree has a
  `.arty` entry at its top. `ARTY.md` and `AGENTS.md` are only read as
  instructions, as for the other CLIs.

## opencode and ArtyCode

Two more routes, `subscription/opencode` and `subscription/artycode`, work
the same way as the two above: off by default, the same limits, the same off
switch, owner's jobs only, and the same refusal of settings planted in the
repository.

```yaml
subscriptions:
  opencode:
    enabled: false
    command: opencode
    args: ["run", "--", "{task}"]
    routeLabel: opencode with your own sign-ins
  artycode:
    enabled: false
    command: arty
    args: ["--permission-mode", "auto-edit", "-p{task}"]
    routeLabel: ArtyCode on your Arty brain
```

Neither was installed here, so these defaults come from their docs
(opencode.ai/docs, read 2026-12-19; ArtyCode's README and docs/permissions.md,
same day) and were not run:

- opencode's documented one-shot form is `opencode run "<prompt>"`. Reading
  the prompt from stdin is not documented, so the task goes as one argument
  after `--`. Its permission rules allow edits and commands by default; add
  `deny` rules in your own opencode config to narrow that. It signs in with
  `opencode auth login` and keeps keys in its own database under
  `~/.local/share/opencode/`.
- ArtyCode's `arty -p "<prompt>"` asks once and exits. `-p{task}` joins the
  task to the flag, so a task that starts with `-` is still the prompt.
  `--permission-mode auto-edit` lets it edit files without asking; a `-p` run
  cannot answer a question, so commands it would ask about are not run. Use
  `auto` to let it run commands too (its own sandbox exists only on Linux with
  bubblewrap). Its key is in `~/.config/arty-cli/config.json` or
  `ARTY_API_KEY`.

A task that is too long for one argument (about 28,000 characters in all on
Windows, 128 KB elsewhere), or that a `.cmd` file cannot take, is refused
before it is counted, and another worker takes the job. opencode may use keys
that are billed by use: a run counts as free in Annex's budgets, so set its
limits with `runsPerHour`, `runsPerDay` and the provider's own spend limit.

Check the flags with `opencode run --help` and `arty --help` before turning
either on, as for the other two.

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
owner token. Besides the basic system variables the allowlist has the CLIs'
own folders (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`), proxy settings
(`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` and their lowercase forms) and CA
settings (`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`), so a CLI that relies on
them can still sign in and reach its provider. It never reads, copies, mounts or stores CLI credential files,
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
makes git metadata read-only. The protected paths include the CLIs' saved
logins and settings (`~/.claude`, `~/.claude.json`, `~/.codex`,
`~/.config/claude`, `~/.local/share/opencode`, `~/.config/arty-cli`, and
`$CODEX_HOME` and `$CLAUDE_CONFIG_DIR` when set), so
no jailed command in any coding task can read them. The opencode and ArtyCode
folders are also hidden under `$XDG_DATA_HOME` and `$XDG_CONFIG_HOME` when
those are set. Consequently the host login and normal cloud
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
the owner's subscription. Only tasks the owner token created reach a
subscription worker (see "Only the owner's own jobs"); this is not a
multi-user subscription service.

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

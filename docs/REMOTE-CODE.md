# Coding from another machine (`cteno code`)

The Cteno core runs on the Mac. You type on the CachyOS laptop; everything
(worktrees, commands, models) runs on the Mac.

```
laptop: cteno code "fix the failing test"  --->  Mac: core :4400  --->  lab3 models
```

## Use

```bash
cteno repos                                   # repositories the server lets you work on
cteno code "fix the failing test"             # the default repository (tasks.workspace)
cteno code --repo myapp --model narwhal "add a --verbose flag"
cteno apply <id> | cteno reject <id> | cteno message <id> "<note>"
```

`cteno code` shows each step as it happens. A command outside the allowed list
stops and asks (`y` once, `a` always for that program, `n` no). At the end it
shows the diff and asks: apply, revise with a note, reject, or keep for later.
Without a terminal it asks nothing, refuses such commands, and prints the
commands to finish with.

Models: `--model narwhal-qwen4` (Qwen4) or `--model narwhal` (Qwen4 Heretic,
abliterated); any online model name from `cteno` works. The overseer review is
off for these tasks, because you are the reviewer.

## Setup on the Mac (config.yaml)

```yaml
server:
  host: 0.0.0.0
  port: 4400
  auth: token
  allowedHosts: ["192.168.3.1:4400"]   # the address the laptop uses
tasks:
  workspace: /Users/you/agent-platform
  repos: [/Users/you/other-repo]        # more repositories, chosen by name
```

Worktrees go to `~/.cteno/sandboxes`, outside every project, so a parent
`package.json` or config cannot leak into a job. Run the core under
`caffeinate -i` so the Mac stays awake.

## Setup on the laptop

- `~/.config/cteno/token`: a named token made on the Mac with
  `curl -X POST -H "Authorization: Bearer $(cat data/owner-token)" -d '{"name":"laptop"}' ...`
- `~/.local/bin/cteno`: sets `CTENO_SERVER` and `CTENO_TOKEN`, runs the CLI.

## Safety

- The API has a token. Without `auth: token` it must not listen beyond loopback.
- Any valid token can approve commands and apply branches. Treat a token like
  an ssh key and revoke it with `cteno token revoke <name>`.
- The link is plain http. The cable between the two machines is private; use
  https (a tunnel) for anything else.
- Commands still run as your user on the Mac, unless `tasks.container` (or
  `container: true` on the task) puts them in a container; see
  [API.md](API.md#containers-for-coding-jobs).

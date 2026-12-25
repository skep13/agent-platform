# Running and using Oriel

The terminal command is `annex`, settings start with `ANNEX_` and data lives in `~/.annex`: the code still uses the
earlier name, and will change in one step later so existing installs keep working.

## From source

To work on the code itself: needs Node 22 or newer; works on Linux, macOS and
Windows.

```bash
npm ci
cp config.example.yaml config.yaml   # then point it at your model servers
npm run dev                          # core on :4400, web UI on :5173
```

In Windows PowerShell type `npm.cmd` and `annex.cmd` for `npm` and `annex` on this page. It refuses the plain names unless
you changed its policy. More in [SERVICE.md](SERVICE.md#windows).

Open http://localhost:5173. The first start makes the owner token, a file
called `owner-token` in the data directory (`./data`, mode 0600), and the web
UI asks you to paste it once. `cat data/owner-token` shows it.

To use the terminal client, build it and put `annex` on your path:

```bash
npm run build
npm link -w @agent-platform/cli
annex start "Write a haiku about tea" --watch
```

If npm answers `EACCES`, its folder belongs to root, as with the Node from nodejs.org on a Mac. Give npm a folder of your
own instead: `npm_config_prefix="$HOME/.local" npm link -w @agent-platform/cli` puts `annex` in `~/.local/bin`, which has
to be on your `PATH`.

`annex --help` lists the commands. It talks to http://127.0.0.1:4400 unless
you pass `--server <url>` or set `ANNEX_SERVER`. On the same machine it finds
the owner token by itself when you run it from the folder that holds `data/`
(or set `ANNEX_DATA_DIR`). For another device or a script, make a named token
and pass it with `ANNEX_TOKEN` (or `--token`, which other users of the
machine can see in the process list):

```bash
annex token                 # where the owner token is stored
annex token new laptop      # prints a new token once
annex token list            # names and dates only
annex token revoke laptop
annex install               # start the core on login (systemd user unit or LaunchAgent)
annex install --print       # show what it would write, write nothing
annex install --force       # replace a service file of that name that it did not make
annex uninstall             # stop it and remove what install made
```

Once the core is running, `annex code` works with the agent on the folder you
are in: each step shows as it happens, changes go to a working copy first, and
`/apply` (or saying so when you leave) brings them into your folder. `annex
chat` is the same session for talking. `annex code "<request>"` hands a coding
task to the server instead (set `tasks.workspace` in `config.yaml` first):

```bash
annex code                                   # work on this folder in the terminal
annex code --continue                        # pick up the newest session for this folder
annex chat --continue                        # resume the latest saved chat for this repository
annex chat --plan                            # read only: no edits or commands
annex repos                                  # repositories the server lets you work on
annex code --repo myapp "fix the failing test"
annex apply <id>                             # merge a finished task's branch
```

The desktop app needs Rust and the Tauri prerequisites for your system. Its
build puts the core and a Node.js runtime inside the app bundle
([docs/DESKTOP.md](DESKTOP.md)):

```bash
npm -w @agent-platform/desktop run dev       # run it (opens a running core)
npm -w @agent-platform/desktop run build     # build Oriel.app with its own core
```

To run the checks CI runs (type checks and tests for core, the provider
adapters, cli and web, then a build): `npm run check && npm run build`.

Set `server.auth: "off"` in `config.yaml` to drop the token on a machine only
you use; the core then refuses to listen on anything but loopback, refuses to
start with `server.allowedHosts` set, answers only loopback `Host` names, and
refuses any request carrying a forwarding header such as `X-Forwarded-For`.
A tunnel or reverse proxy needs token mode: auth off is not safe behind one.

API keys go in environment variables named in `config.yaml`
(`apiKeyEnv`), never in the file itself.

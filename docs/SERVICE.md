# Running the core as a service

`annex install` runs the core in the background as your own user. It is a
first step towards the M1 item "the service runs under its own account": a
separate, dedicated account is not built yet, so the service can still read
whatever your user can read.

## Commands

- `annex install` writes the service file, reloads and (re)starts it. Run it
  again to replace and reload. It refuses to replace a file of the same name
  that it did not make, unless you pass `--force`.
- `annex install --print` shows the service file and the env file path and
  writes nothing.
- `annex install --config <file>` sets `AGENT_PLATFORM_CONFIG` for the service.
  Without it, `AGENT_PLATFORM_CONFIG` from your shell is used if set (install
  says so); otherwise the core looks for `config.yaml` as `npm start` does. A
  relative path in that variable is read against `packages/core`, as the core
  does; a relative `--config` is read against where you run the command.
- `annex uninstall` stops, disables and removes the service file it made. It
  leaves your data directory, tokens and env file alone.

## Where it goes

| System | File |
|---|---|
| Linux | `$XDG_CONFIG_HOME/systemd/user/annex.service` (else `~/.config/...`) |
| macOS | `~/Library/LaunchAgents/ai.annex.core.plist`, logs in `~/Library/Logs/annex/annex.log` |
| Windows | Not supported yet. Start the core by hand: `node dist/main.js` in `packages/core` |

The service runs `node dist/main.js` from `packages/core`, so the config lookup
and the data directory are the same as with `npm start`. The owner token stays
in the data directory and is never written to the service file. The service
uses the Node that ran `annex install`; run it again after changing Node.

## Provider API keys

A service does not see variables exported in your shell. Keys named by
`apiKeyEnv` in your config go in the env file:

- `$XDG_CONFIG_HOME/annex/env` (else `~/.config/annex/env`), on both systems.
- `annex install` creates it with mode 0600 and a one-line header if missing,
  and never overwrites or fills it. You write the values.
- The one supported form is `NAME='value'`: one per line, single quotes, no
  `export`, and no single quote inside the value. systemd and the macOS shell
  read that form the same way. Other forms read differently: systemd ignores a
  line starting with `export`, and the macOS shell cuts an unquoted value at a
  space or `$`. Install warns about these lines (never printing the values) and
  about a file that other users can read.
- On macOS the plist starts the core through `/bin/sh`, which sources the file.
  Install runs `sh -n` on it first and refuses if it cannot be read or has a
  syntax error, since the core would not start.
- Run `annex install` again after editing it to restart the service.

## Restarts

systemd stops retrying after 5 starts in 60 seconds; install runs
`systemctl --user reset-failed` before restarting so a fixed service can start
again at once. launchd restarts only
after a failed exit, at most every 10 seconds.

## Remote access

`annex setup` can add a Cloudflare Tunnel next to the service, installed the
same way (`annex-tunnel.service`, `ai.annex.tunnel`). See
[REMOTE.md](REMOTE.md).

## Starting at boot on Linux

A user service starts at login. To start it at boot without logging in, run
`loginctl enable-linger` once.

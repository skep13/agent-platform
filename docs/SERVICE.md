# Running the core as a service

There are two ways to run the core in the background:

- `annex install` runs it as your own user (a systemd user unit or a
  LaunchAgent). Simple, but the service can read whatever you can read.
- `annex install --system` runs it under its own locked-down `annex` account,
  so agents cannot read your personal files. This is the M1 setup. It is built
  for Linux; on macOS it points you to `scripts/move-core-to-agent.sh`;
  Windows is not supported yet. See [Own account](#own-account-annex-install---system).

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

## Own account: `annex install --system`

### Linux

`annex install --system` makes a script that needs root, and either prints it
or runs it:

- `annex install --system --print` prints the script and changes nothing.
  Read it, then run it with `annex install --system --print | sudo sh`.
- `sudo annex install --system` runs the same script. Run as a normal user
  without `--print`, it stops and shows both commands. It never calls sudo
  itself.

The owner is the user who ran sudo (`SUDO_USER`), or you when you print the
script. Run as root without sudo, it refuses, because it cannot tell who owns
the install. Run `annex uninstall` first if you used the per-user service:
the script refuses while `~/.config/systemd/user/annex.service` exists, since
both would take the same port. It also refuses while a per-user
`cteno.service` is left from the day Annex was called Cteno, and shows how to
remove it. The other way round, `annex install` refuses
while `/etc/systemd/system/annex.service` exists. It is safe to run again;
that refreshes the program, the config copy and the unit, and restarts the
service.

Install marks what it made with `/etc/annex/.annex-install`. If an `annex`
account, `/var/lib/annex` or `/etc/annex` already exists without that mark,
install stops; `--force` takes them over (and lets a later `--purge` remove
them). `--force` also replaces a unit file of the same name. It never
replaces an `/opt/annex` or `/opt/annex.new` that install did not make: move
those away yourself.

What the script does:

| Step | Result |
|---|---|
| Account | System user and group `annex`, home `/var/lib/annex` (mode 0700), shell `/usr/sbin/nologin`, no password |
| Program | The built core (`package.json`, `node_modules`, `packages/core`, and `apps/web/dist` if built) copied to `/opt/annex`, owned by root. Node is used in place, or copied to `/opt/annex/bin/node` if it lives under `/home`, `/root` or `/run/user`, which the service cannot see |
| Config | Your config (`--config`, else `AGENT_PLATFORM_CONFIG`, else `config.yaml` in the repository), opened once as you, checked to be a regular file outside `/srv/annex-work` (the file actually opened, after any links), and copied to `/var/lib/annex/config.yaml`, root-owned, mode 0640, read-only to the service. A config that is a link, not a regular file, or inside `/srv/annex-work` is refused |
| Keys | `/etc/annex/env`, root-only (0600), read by systemd before it drops to `annex`. Made from your `~/.config/annex/env` the first time, else with the header line; never overwritten |
| Shared folder | `/srv/annex-work` (yours, group `annex`, mode 2770, plus default ACLs when `setfacl` is installed). You join the `annex` group, and git in the service trusts repositories there (see below) |
| Service | `/etc/systemd/system/annex.service`, enabled at boot and (re)started |
| Token | Once the core has made its owner token, a copy goes to `~/.config/annex/owner-token` (yours, 0600) |

The data directory is `/var/lib/annex/data` and the core's own folder is
`/var/lib/annex/.annex` (sessions, providers, sandboxes). Relative paths in
the config are read against `/var/lib/annex`. Point `tasks.workspace` at a
repository in `/srv/annex-work`: the service cannot see anything under
`/home`. Log out and back in once after the first install so your account
picks up the `annex` group.

Git in the service trusts every repository in `/srv/annex-work` through one
`safe.directory` line ending in `/*`, which needs git 2.46 or later. With an
older git, install prints a warning and the command to trust each
repository you add, run as `annex`:
`sudo runuser -u annex -- env HOME=/var/lib/annex git config --global --add safe.directory /srv/annex-work/<repo>`.

**The shared folder is a trust boundary.** The service can write everything
in `/srv/annex-work`, including `.git/config` and `.git/hooks` of the
repositories you put there. A git command you run there as yourself can
then run code the service wrote, with your rights. Treat those repositories
as untrusted: do not run git in them as yourself (look at the service's
branches from a separate clone outside the folder, with hooks off), or
review `.git/config` and `.git/hooks` before you do.

The unit runs as `annex` with `NoNewPrivileges`, `ProtectSystem=strict`,
`ProtectHome=yes`, `PrivateTmp`, `PrivateDevices`, no capabilities, the
kernel, clock, hostname, control group and `/proc` protections,
`LockPersonality`, a `@system-service @mount` system call filter and only
Unix, IP and netlink sockets.
It may write only `/var/lib/annex` and `/srv/annex-work`. It does not set
`MemoryDenyWriteExecute`, which Node's JIT cannot run under.
`systemd-analyze security annex.service` rates it about 2.6 (OK; 1.5 before the sandbox allowances below). If a
command an agent runs fails with "Operation not permitted", the system call
filter or the namespace rule is the first place to look.

**Trade-off for the sandbox.** Unattended commands run in a bubblewrap jail,
which makes its own user, mount, process, network and other namespaces and
mounts inside them. So the unit allows those namespaces
(`RestrictNamespaces=user mnt pid net ipc uts cgroup`), adds `@mount` to the
system call filter, and leaves out `RestrictSUIDSGID`, whose filter makes the
`openat2` call that bubblewrap needs fail. The service can therefore make
namespaces and set the SUID or SGID bit on files it owns; it still gains no
privilege from them (`NoNewPrivileges`, no capabilities, nothing it can write
outside `/var/lib/annex` and `/srv/annex-work`). If you do not want unattended
commands in this service, put these lines in a drop-in
(`systemctl edit annex.service`); the empty `SystemCallFilter=` clears the
unit's list first, since filter lines otherwise add up. The jail then refuses
those commands.

```ini
[Service]
RestrictNamespaces=yes
SystemCallFilter=
SystemCallFilter=@system-service
RestrictSUIDSGID=yes
```

How the CLI finds the token: `annex` reads `ANNEX_TOKEN`, then
`$ANNEX_DATA_DIR/owner-token`, then `$XDG_CONFIG_HOME/annex/owner-token` and
`~/.config/annex/owner-token`, then `./data/owner-token`, the last three only
for a server on this machine. The two copies in the config folder are read
only for port 4400, the service's default, so a development core on another
port never gets the service's token; if you move the service to another port,
set `ANNEX_TOKEN`. If your config turns auth off or moves `dataDir`, there is
no token to copy and install says so. Install reads the token as `annex` and
writes the copy as you, and refuses a token file that is a link.

After changing your config or keys, or updating and rebuilding the
repository, run `sudo annex install --system` again. Logs:
`journalctl -u annex.service`.

`annex uninstall --system` (with `--print` to see it, or under sudo) stops,
disables and removes the unit, `/opt/annex` and your token copy. It keeps the
`annex` account, `/var/lib/annex`, `/etc/annex` and `/srv/annex-work`.
`annex uninstall --system --purge` also removes the account, its group,
`/var/lib/annex` and `/etc/annex`, but only when `/etc/annex/.annex-install`
shows install made them; otherwise it changes nothing and says why. It never
removes `/srv/annex-work`, which holds your work; its files keep the old
group id. Uninstall removes `/opt/annex` only when install made it.

### macOS

`annex install --system --print` shows the steps for
[`scripts/move-core-to-agent.sh`](../scripts/move-core-to-agent.sh), which
moves the core to a standard user called `agent` and starts it as a
LaunchDaemon with `UserName` set to `agent`. `annex install --system` without
`--print` shows the same steps and exits with status 1, because it does not
run the script for you. Run `annex uninstall` first if you used the per-user
LaunchAgent. The script expects Node at `/opt/homebrew/bin/node`, the
repository at `~/agent-platform` and `~/.annex/lab3-key`. Undo it with
`sudo bash scripts/move-core-to-agent.sh --undo`.

### Windows

Not supported yet. Start the core by hand as described above.

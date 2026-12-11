# Running the core as a service

There are two ways to run the core in the background:

- `cteno install` runs it as your own user (a systemd user unit or a
  LaunchAgent). Simple, but the service can read whatever you can read.
- `cteno install --system` runs it under its own locked-down `cteno` account,
  so agents cannot read your personal files. This is the M1 setup. It is built
  for Linux; on macOS it points you to `scripts/move-core-to-agent.sh`;
  Windows is not supported yet. See [Own account](#own-account-cteno-install---system).

## Commands

- `cteno install` writes the service file, reloads and (re)starts it. Run it
  again to replace and reload. It refuses to replace a file of the same name
  that it did not make, unless you pass `--force`.
- `cteno install --print` shows the service file and the env file path and
  writes nothing.
- `cteno install --config <file>` sets `AGENT_PLATFORM_CONFIG` for the service.
  Without it, `AGENT_PLATFORM_CONFIG` from your shell is used if set (install
  says so); otherwise the core looks for `config.yaml` as `npm start` does. A
  relative path in that variable is read against `packages/core`, as the core
  does; a relative `--config` is read against where you run the command.
- `cteno uninstall` stops, disables and removes the service file it made. It
  leaves your data directory, tokens and env file alone.

## Where it goes

| System | File |
|---|---|
| Linux | `$XDG_CONFIG_HOME/systemd/user/cteno.service` (else `~/.config/...`) |
| macOS | `~/Library/LaunchAgents/ai.cteno.core.plist`, logs in `~/Library/Logs/cteno/cteno.log` |
| Windows | Not supported yet. Start the core by hand: `node dist/main.js` in `packages/core` |

The service runs `node dist/main.js` from `packages/core`, so the config lookup
and the data directory are the same as with `npm start`. The owner token stays
in the data directory and is never written to the service file. The service
uses the Node that ran `cteno install`; run it again after changing Node.

## Provider API keys

A service does not see variables exported in your shell. Keys named by
`apiKeyEnv` in your config go in the env file:

- `$XDG_CONFIG_HOME/cteno/env` (else `~/.config/cteno/env`), on both systems.
- `cteno install` creates it with mode 0600 and a one-line header if missing,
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
- Run `cteno install` again after editing it to restart the service.

## Restarts

systemd stops retrying after 5 starts in 60 seconds; install runs
`systemctl --user reset-failed` before restarting so a fixed service can start
again at once. launchd restarts only
after a failed exit, at most every 10 seconds.

## Starting at boot on Linux

A user service starts at login. To start it at boot without logging in, run
`loginctl enable-linger` once.

## Own account: `cteno install --system`

### Linux

`cteno install --system` makes a script that needs root, and either prints it
or runs it:

- `cteno install --system --print` prints the script and changes nothing.
  Read it, then run it with `cteno install --system --print | sudo sh`.
- `sudo cteno install --system` runs the same script. Run as a normal user
  without `--print`, it stops and shows both commands. It never calls sudo
  itself.

The owner is the user who ran sudo (`SUDO_USER`), or you when you print the
script. Run as root without sudo, it refuses, because it cannot tell who owns
the install. Run `cteno uninstall` first if you used the per-user service:
the script refuses while `~/.config/systemd/user/cteno.service` exists, since
both would take the same port. The other way round, `cteno install` refuses
while `/etc/systemd/system/cteno.service` exists. It is safe to run again;
that refreshes the program, the config copy and the unit, and restarts the
service.

Install marks what it made with `/etc/cteno/.cteno-install`. If a `cteno`
account, `/var/lib/cteno` or `/etc/cteno` already exists without that mark,
install stops; `--force` takes them over (and lets a later `--purge` remove
them). `--force` also replaces a unit file of the same name. It never
replaces an `/opt/cteno` or `/opt/cteno.new` that install did not make: move
those away yourself.

What the script does:

| Step | Result |
|---|---|
| Account | System user and group `cteno`, home `/var/lib/cteno` (mode 0700), shell `/usr/sbin/nologin`, no password |
| Program | The built core (`package.json`, `node_modules`, `packages/core`, and `apps/web/dist` if built) copied to `/opt/cteno`, owned by root. Node is used in place, or copied to `/opt/cteno/bin/node` if it lives under `/home`, `/root` or `/run/user`, which the service cannot see |
| Config | Your config (`--config`, else `AGENT_PLATFORM_CONFIG`, else `config.yaml` in the repository), opened once as you, checked to be a regular file outside `/srv/cteno-work` (the file actually opened, after any links), and copied to `/var/lib/cteno/config.yaml`, root-owned, mode 0640, read-only to the service. A config that is a link, not a regular file, or inside `/srv/cteno-work` is refused |
| Keys | `/etc/cteno/env`, root-only (0600), read by systemd before it drops to `cteno`. Made from your `~/.config/cteno/env` the first time, else with the header line; never overwritten |
| Shared folder | `/srv/cteno-work` (yours, group `cteno`, mode 2770, plus default ACLs when `setfacl` is installed). You join the `cteno` group, and git in the service trusts repositories there (see below) |
| Service | `/etc/systemd/system/cteno.service`, enabled at boot and (re)started |
| Token | Once the core has made its owner token, a copy goes to `~/.config/cteno/owner-token` (yours, 0600) |

The data directory is `/var/lib/cteno/data` and the core's own folder is
`/var/lib/cteno/.cteno` (sessions, providers, sandboxes). Relative paths in
the config are read against `/var/lib/cteno`. Point `tasks.workspace` at a
repository in `/srv/cteno-work`: the service cannot see anything under
`/home`. Log out and back in once after the first install so your account
picks up the `cteno` group.

Git in the service trusts every repository in `/srv/cteno-work` through one
`safe.directory` line ending in `/*`, which needs git 2.46 or later. With an
older git, install prints a warning and the command to trust each
repository you add, run as `cteno`:
`sudo runuser -u cteno -- env HOME=/var/lib/cteno git config --global --add safe.directory /srv/cteno-work/<repo>`.

**The shared folder is a trust boundary.** The service can write everything
in `/srv/cteno-work`, including `.git/config` and `.git/hooks` of the
repositories you put there. A git command you run there as yourself can
then run code the service wrote, with your rights. Treat those repositories
as untrusted: do not run git in them as yourself (look at the service's
branches from a separate clone outside the folder, with hooks off), or
review `.git/config` and `.git/hooks` before you do.

The unit runs as `cteno` with `NoNewPrivileges`, `ProtectSystem=strict`,
`ProtectHome=yes`, `PrivateTmp`, `PrivateDevices`, no capabilities, the
kernel, clock, hostname, control group and `/proc` protections,
`LockPersonality`, a `@system-service @mount` system call filter and only
Unix, IP and netlink sockets.
It may write only `/var/lib/cteno` and `/srv/cteno-work`. It does not set
`MemoryDenyWriteExecute`, which Node's JIT cannot run under.
`systemd-analyze security cteno.service` rates it about 2.6 (OK; 1.5 before the sandbox allowances below). If a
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
outside `/var/lib/cteno` and `/srv/cteno-work`). If you do not want unattended
commands in this service, put these lines in a drop-in
(`systemctl edit cteno.service`); the empty `SystemCallFilter=` clears the
unit's list first, since filter lines otherwise add up. The jail then refuses
those commands.

```ini
[Service]
RestrictNamespaces=yes
SystemCallFilter=
SystemCallFilter=@system-service
RestrictSUIDSGID=yes
```

How the CLI finds the token: `cteno` reads `CTENO_TOKEN`, then
`$CTENO_DATA_DIR/owner-token`, then `$XDG_CONFIG_HOME/cteno/owner-token` and
`~/.config/cteno/owner-token`, then `./data/owner-token`, the last three only
for a server on this machine. The two copies in the config folder are read
only for port 4400, the service's default, so a development core on another
port never gets the service's token; if you move the service to another port,
set `CTENO_TOKEN`. If your config turns auth off or moves `dataDir`, there is
no token to copy and install says so. Install reads the token as `cteno` and
writes the copy as you, and refuses a token file that is a link.

After changing your config or keys, or updating and rebuilding the
repository, run `sudo cteno install --system` again. Logs:
`journalctl -u cteno.service`.

`cteno uninstall --system` (with `--print` to see it, or under sudo) stops,
disables and removes the unit, `/opt/cteno` and your token copy. It keeps the
`cteno` account, `/var/lib/cteno`, `/etc/cteno` and `/srv/cteno-work`.
`cteno uninstall --system --purge` also removes the account, its group,
`/var/lib/cteno` and `/etc/cteno`, but only when `/etc/cteno/.cteno-install`
shows install made them; otherwise it changes nothing and says why. It never
removes `/srv/cteno-work`, which holds your work; its files keep the old
group id. Uninstall removes `/opt/cteno` only when install made it.

### macOS

`cteno install --system --print` shows the steps for
[`scripts/move-core-to-agent.sh`](../scripts/move-core-to-agent.sh), which
moves the core to a standard user called `agent` and starts it as a
LaunchDaemon with `UserName` set to `agent`. `cteno install --system` without
`--print` shows the same steps and exits with status 1, because it does not
run the script for you. Run `cteno uninstall` first if you used the per-user
LaunchAgent. The script expects Node at `/opt/homebrew/bin/node`, the
repository at `~/agent-platform` and `~/.cteno/lab3-key`. Undo it with
`sudo bash scripts/move-core-to-agent.sh --undo`.

### Windows

Not supported yet. Start the core by hand as described above.

### An own-account service from before the rename

An own-account service installed under the old name (`annex.service`, the
`annex` account, `/var/lib/annex`, `/etc/annex`, `/opt/annex`,
`/srv/annex-work`) is not carried over: renaming a system account and moving
its folders while the service runs, and with configs that name those paths,
is not safe to do automatically. `cteno install --system` stops while the old
unit, or your old per-user `annex.service`, is installed and shows how to
remove it. To move by hand: remove the old unit, run
`sudo cteno install --system`, stop the new service, copy what you want to
keep (for example `/var/lib/annex/data` to `/var/lib/cteno/data` and the
repositories in `/srv/annex-work` to `/srv/cteno-work`), give the copies to
the new account (`chown -R cteno:cteno /var/lib/cteno/data`, and
`chown -R "$USER":cteno` for what you copied into `/srv/cteno-work`), and run
`sudo cteno install --system` once more: it starts the service and copies the
owner token from the old data to you. Then remove the old account with
`userdel annex` and `groupdel annex`.

# Running the core as a service

There are two ways to run the core in the background:

- `annex install` runs it as your own user (a systemd user unit or a
  LaunchAgent). Simple, but the service can read whatever you can read.
- `annex install --system` runs it under its own locked-down `annex` account,
  so agents cannot read your personal files. This is the M1 setup. It is built
  for Linux, macOS and Windows. See [Own account](#own-account-annex-install---system).
- A container runs the core from the `Dockerfile` and `compose.yaml` in the
  repository, with its data in a volume. See [Docker](#docker).

## Commands

- `annex install` writes the service file, reloads and (re)starts it. Run it
  again to replace and reload. It refuses to replace a file of the same name
  that it did not make, unless you pass `--force`.
- On a Mac where nobody is signed in at the screen, over ssh for example, it
  writes the file and says that the core starts at the next sign-in there. For a
  Mac nobody signs in to, use `sudo annex install --system`.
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
| Windows | `annex install` (per user) is not supported yet: start the core by hand with `node dist/main.js` in `packages/core`, or use `annex install --system` below |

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

### Cloud sign-ins

Providers of kind `bedrock`, `vertex` and `foundry` use the cloud's own sign-in
([CLOUD-MODELS.md](CLOUD-MODELS.md#models-through-aws-bedrock-google-vertex-ai-and-microsoft-foundry)),
and a service does not read your shell's variables. Put the names the cloud
documents in the env file above:

```bash
MY_BEDROCK_KEY=...                                        # with apiKeyEnv: MY_BEDROCK_KEY
MY_FOUNDRY_KEY=...                                        # with apiKeyEnv: MY_FOUNDRY_KEY
GOOGLE_APPLICATION_CREDENTIALS=/path/to/credentials.json  # for Vertex AI
```

- `annex install` runs as you, so a sign-in in your home folder is found.
  Microsoft Entra through `az login` also needs `az` on the service's `PATH`.
- `annex install --system` and Docker run as another account that cannot see your
  home folder. Name a key as above, or give it credentials made for a service. A
  file named there must be readable by that account. In Docker, mount it read
  only. The image has none of the clouds' command line tools.

## One core per data directory

A core locks its data directory (`core.lock`, which the system frees when the process ends,
also after a crash) and takes its port before it reads anything there. If another core has
the directory, or the port is in use, it says so and stops, and no stored job changes. To
run two cores, give each its own `dataDir` and `server.port`.

## Task storage: files or SQLite

By default the task list is kept in `tasks.json` in the data directory. Set

```yaml
storage:
  backend: sqlite
```

(the name is not case sensitive). Without a `storage` section the environment
variable `ANNEX_STORAGE=sqlite` does the same; a service reads it from its env
file (see "Provider API keys" above), not from your shell. The example config
leaves `storage` out so the variable keeps working. Tasks and their timelines
are kept in `annex.db` in the data directory. Chats, memory, schedules, tokens,
connectors, subscription usage and push subscriptions stay in their own files
for now.

- The first start with `sqlite` imports `tasks.json` in one transaction, then
  renames it to `tasks.json.pre-sqlite`. That file is a backup and is never
  deleted. The import is safe to repeat: if the core stops partway nothing is
  half imported, and the next start finishes the job. If a `tasks.json` turns
  up again later, each task is compared with the database copy by its
  `updatedAt`: the newer one is kept, and every task skipped or replaced is
  printed at start.
- Going back to files: stop the core, then run
  `npm -w @agent-platform/core run export-tasks -- <dataDir>` (after
  `npm run build`). It writes `tasks.json` from the database and renames
  `annex.db` to `annex.db.exported-<time>`, then set `storage.backend: files`.
  While `annex.db` is in the data directory the files backend refuses to start
  and says so, so a task list never silently looks empty.
- `annex.db` has mode 0600, runs in WAL mode with a 5 second busy timeout, and
  is held by one core at a time: a second core on the same `dataDir` stops with
  a message naming the file. Schema changes are numbered, forward only, and
  copy the database to `annex.db.before-vN` first.
- Backups: a core that is running keeps recent writes in `annex.db-wal`, so
  copying `annex.db` alone can miss tasks. On Linux and macOS, stop the core
  (it folds the log in when it shuts down on SIGTERM or SIGINT) and copy
  `annex.db`. Windows services are stopped hard, so `annex.db-wal` stays behind
  there: copy `annex.db` and `annex.db-wal` together after the stop, or run
  `export-tasks` (below) for a copy as `tasks.json`.
- A copy of the whole data directory also holds [stored secrets](SECRETS.md#where-it-is-kept)
  and the key that opens them. Leave `secrets/key` out of a backup.
- With `annex install --system` the data directory belongs to the service
  account, so run the export as that user, for example
  `sudo -u annex node /opt/annex/packages/core/dist/export-tasks.js <dataDir>`
  (use your install path and data directory). Run as root it would leave a
  root-owned `tasks.json` the service cannot read.
- `export-tasks` refuses a data directory with no `annex.db`; it never creates
  folders or databases.
- If `annex.db` is damaged or empty and the core will not start, move that file
  away yourself (the core never deletes it) and start again; tasks come back
  from a `tasks.json` or its `.pre-sqlite` backup, or from `annex.db.before-vN`.
- A damaged `annex.db` or `tasks.json`, a locked database or a Node without
  `node:sqlite` stops the start with one line starting `storage error:` and
  exit code 1. Neither file is changed or deleted; restore a backup or move it
  away.
- Needs Node 22.13 or newer (the built-in `node:sqlite`, no extra package).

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
| Program | The built core (`package.json`, `node_modules`, `packages/core`, the libraries `packages/registry`, `packages/router` and `packages/agents`, and the provider adapters and `apps/web/dist` if built) copied to `/opt/annex`, owned by root. Node is used in place, or copied to `/opt/annex/bin/node` if it lives under `/home`, `/root` or `/run/user`, which the service cannot see |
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
`~/.config/annex/owner-token`, then the data folder of the install script's own
core (`$ANNEX_INSTALL_DATA_DIR`, which its `annex` command sets), then
`./data/owner-token`, all but the first only for a server on this machine. So a
token left from the time the core ran as you does not get in the way. The two copies in the config folder are read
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

`annex install --system` does the same job on macOS with a hidden `_annex`
role account and a LaunchDaemon. It replaces `scripts/move-core-to-agent.sh`,
which needed a hand-made `agent` user. The commands, `--print`, `--force`,
`--config`, the owner rules and the refusal to run beside the per-user service
work as on Linux; `sudo annex install --system` runs the script, and
`annex install --system --print | sudo sh` runs it from a printed copy. The
per-user `annex install` refuses while `/Library/LaunchDaemons/ai.annex.core.plist`
exists. The script also refuses while the per-user LaunchAgent
(`~/Library/LaunchAgents/ai.annex.core.plist`) or the old script's daemon
(`/Library/LaunchDaemons/com.annex.core.plist`) is installed; for the old
daemon, run `sudo bash scripts/move-core-to-agent.sh --undo` first.

| Step | Result |
|---|---|
| Account | Hidden user and group `_annex` made with `dscl`, the highest id from 499 down to 300 that no user or group in any directory (`dscl /Search`) uses, so it stays clear of the ids macOS 15 takes from 300 up; home `/var/lib/annex` (mode 0700), shell `/usr/bin/false`, no password, hidden from the login window |
| Program | The built core copied to `/opt/annex`, owned by root. Install refuses an `/opt` that is a link, not owned by root, or writable by group or others. Node is used in place, or copied to `/opt/annex/bin/node` if it lives under `/Users` (outside `/Users/Shared`) or `/var/root`, which the account cannot read; install checks that `_annex` can run it before it stops the old daemon |
| Config | Read once as you with `sudo -u`, by its resolved path, and refused if it is a link, not a regular file, or inside `/Users/Shared/annex/work` (compared by device and inode, so another spelling of the path does not slip past). The copy is staged in `/etc/annex`, made root-owned, group `_annex`, mode 0640, moved to `/var/lib/annex/config.yaml` and locked with the `uchg` flag, so `_annex`, which owns `/var/lib/annex`, cannot replace it (macOS has no `ReadOnlyPaths`). Install checks with one `stat` that the locked file is the one it moved in and carries the `uchg` flag, and stops if not. A config kept from an earlier install must be root-owned with a single name before it is locked the same way. Before it changes the config, log or shared folder, install stops the job, removes any `_annex` crontab (cron keeps tabs by name, so a new `_annex` would inherit one) and kills every process still running as `_annex` (and stops if any is left), so nothing can swap or hard-link a file between a check and the lock. Adding a host name from the web page then answers that the config is read-only: add it to your own config and run install again. The `/proc` walk that Linux uses to check the opened file does not exist on macOS, so a link swapped in the instant between the check and the read is not caught; the check covers the folders the service can write |
| Keys | `/etc/annex/env`, root-owned, group `_annex`, mode 0640. launchd has no `EnvironmentFile`, so the plist starts the core through `/bin/sh`, which reads this file as `_annex`. Made from your `~/.config/annex/env` the first time, else with the header line; never overwritten |
| Shared folder | `/Users/Shared/annex/work` (yours, group `_annex`, mode 0770). Its parent `/Users/Shared/annex` is root-owned, mode 0755, because `/Users/Shared` is writable by everyone: anyone could plant a link there, and nobody but root can change the parent. Install refuses if `/Users`, `/Users/Shared`, the parent or the folder is a link, not a folder or has the wrong owner, makes them with plain `mkdir`, changes them only with `chown -h` and `chmod -h`, and checks them again after. Because macOS has no setgid folders, you and `_annex` each get two access list entries: one on the folder itself without the right to delete or rename it, and one inherited only by what is inside, with full rights. Install resets the folder's access list to these entries each time. Git in the service trusts repositories there when the git the service runs is 2.46 or later; install checks that git as `_annex` with the daemon's PATH. Apple's `/usr/bin/git` (first on that PATH) is older, so install prints the command to trust each repository you add. The core also uses this folder for files dropped on the web page |
| Service | `/Library/LaunchDaemons/ai.annex.core.plist`: `UserName` and `GroupName` `_annex`, `RunAtLoad`, `KeepAlive` after a failed exit, a 10 second throttle, `Umask` 7, logs in `/var/log/annex/annex.log`. `/var/log/annex` is root-owned, mode 0755, and only `annex.log` belongs to `_annex`, so the account cannot plant a link where launchd opens the log. Install clears `uchg` and `uappnd` on the old log, moves it to `annex.log.1`, and puts a new file made under a fresh name in its place, rather than changing or truncating the old file. The folder's access list is cleared. Purge clears `uchg` and `uappnd` before it removes the folder. The job is enabled before it is loaded. The install script sets `PATH` to `/usr/bin:/bin:/usr/sbin:/sbin` first, so it never runs tools from your own PATH as root |
| Token | Once the core answers, a copy of its owner token goes to `~/.config/annex/owner-token` (yours, 0600) |

Point `tasks.workspace` at a repository in `/Users/Shared/annex/work` and run
install again: the service cannot open your home folder (macOS makes it
closed to other accounts), so chats and coding jobs cannot use a repository
there.

Install marks what it made with `/etc/annex/.annex-install`. An existing
`_annex` account or group, `/var/lib/annex`, `/etc/annex` or `/var/log/annex`
without that mark stops install; `--force` takes them over. It is safe to run again: that refreshes the
program, config copy and plist and restarts the daemon. After changing your
config or keys, or rebuilding the repository, run it again.

`annex uninstall --system` stops the daemon and removes the plist,
`/opt/annex` (only if install made it) and your token copy (removed as you).
It always tries to unload the job, even when the plist is gone, then removes
the `_annex` crontab (only "no crontab" counts as nothing to do; any other
error stops it) and kills every process still running as `_annex`, stopping if
any is left. It keeps the
account, `/var/lib/annex`, `/etc/annex`, `/var/log/annex` and
`/Users/Shared/annex/work`. `--purge` also removes the account, its group and
those folders (clearing the config's `uchg` flag first), but only when the
marker shows install made them. Because the crontab and processes are gone
before the account is deleted, nothing keeps running under an id that no
longer has a name. It deletes the
account records first, so if macOS refuses (`eDSPermissionError`, seen when the
script is run over ssh), the data folders and the marker stay and the command
can be run again from Terminal on the Mac itself, or by hand with
`sudo sysadminctl -deleteUser _annex`. It never removes
`/Users/Shared/annex/work`.

#### After --purge and a new install

macOS access list entries name an account by its UUID, not its name, and
files keep the group id they were made with. `--purge` deletes `_annex`, so a
later install makes a new `_annex` with a new UUID (and often a new id). The
folder `/Users/Shared/annex/work` itself gets fresh entries, and new files
inherit them, but files and folders already inside keep entries for the old
account: `ls -le` shows a long UUID instead of `group:_annex`, and the new
service cannot change them. Install does not repair them itself, because that
would mean root walking a tree the service can write.

Repair them once by hand, as the owner of each file, never as root over the
whole tree. macOS lets any user hard-link a file it does not own, so the old
account could have left names in the work folder for `/etc/sudoers`, a
LaunchDaemon plist, or a program you own such as one under `/opt/homebrew`.
A `chmod +a` on such a name changes the real file and would give the new
account write access to it. So every `find` below keeps to one owner with
`-user`, and skips any file with more than one name with `-links 1`.

1. Find out who owns the old account's files:

   ```sh
   sudo find /Users/Shared/annex/work -nouser -exec stat -f '%u %N' {} +
   ```

   Nothing printed means the new `_annex` got the old id (install takes the
   highest free id from 499 down, so it usually does) and owns them.
   Otherwise the first number on each line is the old id; call it `OLD_ID`
   below.

2. Stop the service, remove anything that would start `_annex` code again,
   and stop every process still running as `_annex`, or as the old id if
   step 1 printed one. `launchctl bootout` stops the job, but a child that
   started its own session or forked twice can outlive it. `--purge` already
   kills the old account's processes before it deletes the account, so the
   old id lines should find nothing.

   ```sh
   sudo launchctl bootout system/ai.annex.core
   sudo crontab -u _annex -l
   sudo crontab -u _annex -r
   sudo launchctl print user/$(id -u _annex)
   sudo launchctl bootout user/$(id -u _annex)
   sudo pkill -KILL -U _annex
   sudo pkill -KILL -u _annex
   sudo pkill -KILL -U "$OLD_ID"
   sudo pkill -KILL -u "$OLD_ID"
   pgrep -U _annex; pgrep -u _annex; pgrep -U "$OLD_ID"; pgrep -u "$OLD_ID"
   ```

   Run `crontab -r` only if `crontab -l` listed something, the `user/`
   bootout only if `print` shows that domain, and the `OLD_ID` lines only if
   step 1 printed an id. Every `pgrep` must print nothing; if one prints
   process ids, run the `pkill` lines again.

3. As yourself, without `sudo`, for your own files:

   ```sh
   find /Users/Shared/annex/work -mindepth 1 -type d -user "$(id -u)" -execdir chmod -h +a "group:_annex allow list,add_file,search,add_subdirectory,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity,delete,file_inherit,directory_inherit" {} \;
   find /Users/Shared/annex/work -mindepth 1 -type f -user "$(id -u)" -links 1 -execdir chmod -h +a "group:_annex allow read,write,append,execute,delete,readattr,writeattr,readextattr,writeextattr,readsecurity" {} \;
   ```

4. As the new `_annex`, for the files it now owns (only when step 1 printed
   nothing):

   ```sh
   sudo -u _annex find /Users/Shared/annex/work -mindepth 1 -type d -user _annex -execdir chmod -h +a "group:_annex allow list,add_file,search,add_subdirectory,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity,delete,file_inherit,directory_inherit" {} \;
   sudo -u _annex find /Users/Shared/annex/work -mindepth 1 -type f -user _annex -links 1 -execdir chmod -h +a "group:_annex allow read,write,append,execute,delete,readattr,writeattr,readextattr,writeextattr,readsecurity" {} \;
   ```

5. Only if step 1 printed files: their owner id no longer exists, so only
   root can change them. Keep the same `-user` and `-links 1` guards, so
   names for files of any other owner are skipped:

   ```sh
   OLD_ID=<the id step 1 printed>
   sudo find /Users/Shared/annex/work -mindepth 1 -type d -user "$OLD_ID" -execdir chmod -h +a "group:_annex allow list,add_file,search,add_subdirectory,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity,delete,file_inherit,directory_inherit" {} \;
   sudo find /Users/Shared/annex/work -mindepth 1 -type f -user "$OLD_ID" -links 1 -execdir chmod -h +a "group:_annex allow read,write,append,execute,delete,readattr,writeattr,readextattr,writeextattr,readsecurity" {} \;
   ```

6. Start the service again:

   ```sh
   sudo launchctl bootstrap system /Library/LaunchDaemons/ai.annex.core.plist
   ```

`-links 1` also skips files that really do have two names, most often the
files under `.git/objects` of a repository cloned from a local path, which
git hard-links. Git never changes those files in place, so the service can
still use the repository. To give the new account entries on them too, clone
the repository again with `git clone --no-hardlinks`.

`find` without `-L` does not follow links, and `-type d` and `-type f` skip
them. `-execdir` runs `chmod` from inside the folder `find` has already
entered, on the name alone, so a folder higher up that is renamed and
replaced by a link during the walk does not send `chmod` elsewhere, and
`chmod -h` changes a link itself if one is put in place of the name between
`find` and `chmod`. What this relies on is that nothing else writes the
folder during the walk: with every `_annex` process stopped, only you and
root can. `-mindepth 1` leaves the work folder itself to install. The stale
UUID entries do no harm and can stay. A plain uninstall and reinstall keeps
the account, so this is needed only after `--purge` (or after deleting
`_annex` by hand).

The daemon is not sandboxed the way the Linux unit is: launchd has no
equivalent of `ProtectSystem` or the system call filter. What keeps it away
from your files is the account itself, so keep your home folder closed to
other users (macOS does this by default). The shared folder is the same trust
boundary as on Linux: the service can write inside it, including each
repository's `.git/config` and `.git/hooks`. Like Linux, `/etc/annex/env`
is readable by `_annex`: launchd has no way to load it as root first.

### Windows

You need git and Node 22 or newer. In Windows PowerShell, in a folder of your own profile:

```powershell
git clone https://github.com/skep13/agent-platform.git
cd agent-platform
npm.cmd ci
npm.cmd run build
npm.cmd link -w @agent-platform/cli
copy config.example.yaml config.yaml
```

Type `npm.cmd` and `annex.cmd`, as here: unless you changed its policy, PowerShell refuses plain `npm` and `annex`
because "running scripts is disabled on this system". Leave the policy as it is. In `cmd` both forms work.

Point `config.yaml` at your model servers, then choose how the core runs:

- **By hand, as you.** `cd packages\core`, then `node dist/main.js`. In a second window, in the `agent-platform` folder,
  `annex.cmd open` opens the page signed in, and `annex.cmd doctor` checks the install. Ctrl+C stops the core. Your data is in
  `agent-platform\data`.
- **From boot, under its own account.** `annex.cmd install --system`, in a PowerShell opened with *Run as administrator*. The
  rest of this section is about that. It uses port 4400 too, so stop a core you started by hand first. It starts with data of
  its own, in `%ProgramData%\Annex`.

To update: stop the core, `git pull`, `npm.cmd ci`, `npm.cmd run build`, and start it (or run the install line) again. Your data
and `config.yaml` stay. To remove a core you ran by hand: stop it, `npm.cmd rm -g @agent-platform/cli`, and delete the
`agent-platform` folder, with your data in it, and `.annex` in your profile folder.

Commands can't be sandboxed on Windows: `annex doctor` shows `FIX  Sandbox`, scheduled jobs and chat apps can only read
and search, and [no secret can be stored](SECRETS.md).

The own-account service was tried on a Windows 10 Pro virtual machine (Windows PowerShell 5.1) on
2026-12-13, with every step of the test list in
[COLLABORATION.md](COLLABORATION.md) except a real GitHub push, which
followed on 2026-12-18: `annex pr` pushed a coding job's branch from
`annex-work` as `annex` over HTTPS, with a fine-grained token for one
repository read from `%ProgramData%\Annex\env`, and opened the pull request.
`annex install --system` makes the same kind of setup as on Linux, using only
what Windows has built in (Windows PowerShell 5.1, Task Scheduler, .NET
access control classes, `robocopy` and `cmd /c rd`). Run it from an elevated
64-bit Windows PowerShell (Run as administrator), in the repository after
`npm run build`; without elevation it refuses and says how, and in
PowerShell 7 (`pwsh`) it refuses too. `--print` shows the PowerShell script
and changes nothing; to run a checked copy yourself:

```
annex.cmd install --system --print > annex-install.ps1
powershell -ExecutionPolicy Bypass -File annex-install.ps1
```

Without `--print`, the script is gzip-packed, base64-encoded and passed to
`powershell.exe` as one `-Command` line (a small loader unpacks it and runs
it with `Invoke-Expression`), because the plain script is longer than a
Windows command line allows. The loader has no double quotes or
backslashes, so Windows passes it as one argument. Nothing is written to a
temporary file.

What it makes:

| What | Where |
|---|---|
| Account | local user `annex`, made with `New-LocalUser`, random password handed only to Task Scheduler (never printed, logged or written to a file); never expires, cannot be changed by the user, hidden from the sign-in screen, and given the `Log on as a batch job` right (`SeBatchLogonRight`, through `LsaAddAccountRights`), which a task that runs whether anyone is logged on or not needs; by default only Administrators, Backup Operators and Performance Log Users have it. The small C# helper that calls it is compiled by `Add-Type` in a new folder under `%SystemRoot%\Temp` that only Administrators and SYSTEM can use, with `TMP` and `TEMP` pointed there for the compile only, and the folder is removed afterwards. Each install sets a new password just before it registers the task with it. An existing `annex` account that is in Administrators is refused. |
| Program | `%ProgramFiles%\Annex` (the built core, `node_modules` with the built libraries and provider adapters in it, a copy of `node.exe`, and `run.ps1`); only Administrators can write it |
| Data | `%ProgramData%\Annex`: `config.yaml`, `env`, the marker (the service can only read these), `data\` (the core's data, owner token included) and `logs\` (the service can write these two) |
| Shared work folder | `%ProgramData%\annex-work`, for you and `annex` |
| Service | scheduled task `\Annex`: starts at boot as `annex` with its stored password (runs whether anyone is logged on or not), no time limit. `run.ps1` restarts the core when it exits with an error (5 seconds, doubling to 60) and stops when it exits cleanly |
| Marker | `%ProgramData%\Annex\.annex-install`, and `.annex-install` in the program folder |
| Token copy | `%ProgramData%\Annex\owner\<you>\owner-token`, readable by you, SYSTEM and Administrators only; `annex` cannot read or change it. `annex` (the CLI) finds it there from `ProgramData` and `USERNAME` (and reads it only for port 4400, as on Linux) |

Every folder above under ProgramData is made in one step with its final
owner (Administrators) and a protected access list (no inheritance):

| Folder | Access list |
|---|---|
| `%ProgramData%\Annex` | SYSTEM and Administrators full; `annex` read and execute |
| `data`, `logs` | SYSTEM and Administrators full; `annex` read, execute and write on the folder itself, and modify on what is inside |
| `owner`, `owner\<you>` | SYSTEM and Administrators full; you read and execute on your own folder |
| `%ProgramData%\annex-work` | SYSTEM and Administrators full; you and `annex` read, execute and write on the folder itself, and modify on what is inside |

Neither you nor `annex` gets DELETE or the right to change the access list
on a folder this table names, so neither can rename one away and put a
junction in its place. A writer could still empty `data`, `logs` or
`annex-work` and turn the empty folder into a mount point, so install puts a
file `.annex-keep` in each, owned by Administrators with a protected access
list that lets `annex` (and you, in `annex-work`) only read it. Neither of you
can delete it, so those folders are never empty. The file is made under a
random name in `%ProgramData%\Annex`, where only administrators can write,
and then renamed into place; a rename never replaces or follows a name that
is already there. If `.annex-keep` already exists and is not an
Administrators-owned plain file that only administrators can write, install
refuses.

**Squatting and links.** Any user can make folders in `%ProgramData%`, and
the maker owns them. So before it changes anything, install refuses (even
with `--force`) when:

- `%ProgramData%\Annex`, `annex-work` or the program folder exists and its
  owner is not Administrators (S-1-5-32-544) or SYSTEM (S-1-5-18), or it is a
  link (reparse point);
- anyone but SYSTEM and Administrators can write in `%ProgramData%\Annex`
  (and anyone but `annex` too in `data` and `logs`; you and `annex` too in
  `annex-work`), or anyone else can rename it or change its access list;
- anything in `%ProgramData%\Annex` outside `data` and `logs` is a link or is
  owned by another account, or anything in the program folder is a link;
- `annex-work` exists but does not give you and the current `annex` account
  write access (for example after `--purge` made a new account necessary):
  move it away, install, then move your work into the new one.

The marker counts only after those checks pass. The owner token is copied
only from a file the `annex` account owns, read through one open handle, and
only when it looks like a token. Paths come from the system's known folders,
not from environment variables such as `%ProgramData%`, which a user can
override for their own processes.

**Where the repository and the config live.** Keep the repository you run
install from, and the config, in your profile (for example
`C:\Users\<you>\annex`), never in a folder at the root of a drive (such as
`C:\annex`) or in `annex-work`. A folder made at the root of `C:` lets every
signed-in user, `annex` included, change what is in it. So, for the
repository and the config, install refuses when any part of the path is a
link or is owned by anyone but you, Administrators, SYSTEM or
TrustedInstaller, or when anyone else can delete, rename, change the access
list of, or take over a part of the path, or delete what is inside the
folder above it. For the config it also refuses
when anyone else can write the file, when the file is in `annex-work` or
`%ProgramData%\Annex`, or when it is owned by anyone but you, SYSTEM or
Administrators. It checks the config before changing anything and again on
the line right before it copies it (read through one handle).

The repository matters even more than the config: `annex install --system`
itself runs elevated from it (Node loads the CLI from
`packages\cli\dist` and its `node_modules`), before any check of the
script can run. Whoever can write anything in the repository can run code
as an administrator the next time you install or uninstall. So the whole
repository, not only its path, must be writable only by you and
administrators; a clone in your profile is, by default.

The task runs `run.ps1`, which drops any inherited `NODE_OPTIONS`,
`AGENT_PLATFORM_CONFIG` and `GIT_CONFIG_*` (the `annex` account could set
those for itself), loads `NAME='value'` lines from `%ProgramData%\Annex\env`
(the same form as on Linux; put provider keys there, then run install again
to restart; an `AGENT_PLATFORM_CONFIG` line is ignored), then sets
`AGENT_PLATFORM_CONFIG` to `%ProgramData%\Annex\config.yaml`, adds
`safe.directory` for `annex-work` after any `GIT_CONFIG_*` entries from the
env file, and starts the copied Node on the copied core. Before each start it
moves `logs\annex-error.log` to `logs\annex-error.log.1`, so the error output
of the run before is kept; `logs\annex.log` is overwritten. `logs\run.log`
keeps one line per exit. When Node cannot be started at all, `run.ps1` writes
why to `run.log` and tries again with the same backoff, so the task does not
end on an error. Because `config.yaml` is read-only for the service, the
core cannot add allowed hosts to it by itself, as on Linux.

**Why the shared folder is under ProgramData and not `%PUBLIC%`.** The Public
profile is meant to be shared by every user and its defaults let all of them
write; here the folder gets its own access list, so only you and `annex` can
use it, and nothing depends on what the Public defaults are. It also keeps
work out of Explorer's Public shortcuts and out of your profile, which `annex`
must not read. Put the repositories the service works on there and point
`tasks.workspace` at one. Git in the service trusts everything in that folder
through `safe.directory` set in `run.ps1` with `GIT_CONFIG_COUNT`; the `/*`
form needs git 2.46 or later, and with older git you must trust each
repository by hand, as on Linux. The same trust-boundary warning applies: the
service can write `.git/config` and `.git/hooks` there.

**How `annex` is kept out of your profile.** The `annex` account is a plain
local user, not an administrator. Like every account it counts as Everyone
and Authenticated Users, and Authenticated Users is itself a member of the
local Users group, so `annex` gets whatever Users, Authenticated Users or
Everyone are granted. A profile folder such as `C:\Users\<you>` gets, by
default, full control only for you, SYSTEM and Administrators, so `annex`
cannot read it. Nothing is denied explicitly (an explicit deny would be
broader than needed); this relies on those default profile access lists. If
you gave Users, Authenticated Users or Everyone access to your profile or to
a folder in it, `annex` can read what that grants. Check it with
`icacls "%USERPROFILE%"`. Its password is random and only Task Scheduler
holds it, so nobody signs in as `annex`.

**The owner.** The owner is the account that runs the command, taken from the
running process's own identity, and `%USERNAME%` must name that same account
(a domain or Entra ID account with the same short name as a local one is
refused rather than mixed up); running as `SYSTEM` or as a machine account is
refused. When you elevate with a different administrator account, that
account is the owner, so the token copy and the shared folder are for it.

`annex uninstall --system` (elevated, or with `--print`) stops and removes
the `\Annex` scheduled task, ends every process that runs as the `annex`
account (so Git, shells and dev servers the service started stop too) or
whose program is in `%ProgramFiles%\Annex` (matched by full path, never by
name or command line), removes that folder and your token copy, and disables
the `annex` account. It keeps the account, `%ProgramData%\Annex` and
`%ProgramData%\annex-work`. `--purge` also removes `%ProgramData%\Annex`, then
the account, its profile folder and the sign-in screen entry, but only when
`%ProgramData%\Annex\.annex-install` shows install made them and the checks
above pass; otherwise it changes nothing and says why. Before it removes
anything, it disables `annex` and takes its `Log on as a batch job` right
away, so a purge that stops part way never leaves `annex` enabled with that
right. Windows
keeps the profile of an account whose task has run loaded until a restart,
so `--purge` usually stops once `%ProgramData%\Annex` is gone, with `annex`
disabled, and asks you to restart Windows and run it again; the second run
removes the account and its profile. A purge that stopped for any reason can
be run again: an `annex` account whose description is the one install gives
it (`Annex service`) is then removed without the marker, and what is left of
`%ProgramData%\Annex` too, if `annex` can read it. `--purge` also refuses while anything in
`%ProgramData%\Annex`, `data` included, is a link (a sandbox that ran
`npm install` can leave junctions there): remove those first. Folders are
deleted with `cmd /c rd /s /q`, which removes a junction without following
it. It never removes `annex-work`; access entries for the removed account
stay on it as an unknown SID. A scheduled task named `Annex` that install
did not make (its description differs), a program folder without the
marker, or an existing `annex` account without the marker are refused;
`--force` takes over the task and account only, never a foreign program
folder, and never skips the ownership and link checks.

**Known limits on Windows.**

- Not done: the Linux hardening (system call filter, read-only system,
  private temp). The account's lack of rights is the boundary here.
- The task logs on with a password, not S4U: S4U would avoid storing a
  password, but its logon has no network credentials or DPAPI keys, and it
  has not been tried for a boot task as another user.
- A config inside a OneDrive folder is refused (its files are reparse
  points); copy it out first.
- The `annex` account can still set environment variables, PowerShell
  modules and the like for its own processes. `run.ps1` drops the variables
  above; anything else only affects code that already runs as `annex`.
- A token copy made for one owner stays if another user later installs;
  `annex uninstall --system` run by the first owner removes it.
- `Stop-ScheduledTask` ends `run.ps1`; install and uninstall then end what
  is left that runs as `annex` or from the program folder, and wait up to 30
  seconds before they give up.
- If `rd` fails part way through `%ProgramData%\Annex` during `--purge`,
  run the purge again once nothing is using the folder: the account is only
  removed after the folder, and the `Annex service` description plus its read
  grant on the folder let the re-run finish without the marker.
- Only the path to the repository is checked for other writers, not every
  file inside it, and that check runs only after the elevated CLI has
  already started from it (see above).

## Install script

`scripts/install.sh` installs the core and the `annex` command for your own
user on Linux and macOS, from source. Clone the repository, pick a release tag,
check it out and run its script for that same tag:

```sh
git clone https://github.com/skep13/agent-platform.git
cd agent-platform
git tag --sort=-creatordate
git checkout <tag>
sh scripts/install.sh --ref <tag>
sh scripts/install.sh --ref <tag> --service
```

The last line is the same install, started on login. Without `--ref` the script
installs `main` as it is that day, not the tag you checked out.

- It needs git and Node 22 or newer with npm, refuses to run as root, and
  never uses sudo.
- The code goes in `~/.local/share/agent-platform` (`--dir`, or `ORIEL_DIR`),
  at the branch or tag given by `--ref` (`ORIEL_REF`, default `main`). It runs
  `npm ci` and `npm run build` there.
- It writes two commands to `~/.local/bin` (`--bin`, or `ORIEL_BIN`): `annex`,
  and `annex-core`, which starts the core in the terminal. Both default
  `AGENT_PLATFORM_CONFIG` to the config of the install: your own if that
  variable is set when the script runs, else `~/.annex/config.yaml`; `annex` also defaults
  `ANNEX_INSTALL_DATA_DIR` to `~/.annex/data`, so it finds the owner token from any
  folder, and `ANNEX_SERVER` to the port in the config.
- It writes `~/.annex/config.yaml` only when it is missing and
  `AGENT_PLATFORM_CONFIG` is not set: token auth on 127.0.0.1, port 4400
  (`ORIEL_PORT`, a whole number from 1 to 65535), an Ollama on this machine, and `~/annex-files` as the folder
  chats work in (made a git repository with one empty commit if new or empty).
  The desktop app reads and writes the same file, so the two share one core.
- `--service` runs `annex install` at the end, so the core starts on login.
- `--try` starts a new version once on the side, with an empty home and a free port, and reads your config with it. If either
  fails, nothing is changed. The new version gets ten minutes to answer (`ORIEL_TRY_SECONDS`), since a first start
  from a slow disk can take minutes. The core uses this when it updates itself, which it does from release tags every six hours
  unless you switch it off in Settings, then Updates.
- Run it again with a newer tag to update: it fetches `--ref`, builds
  it in a folder beside the installed one and puts it in place once that worked,
  so an update that fails leaves `annex` as it was. It only
  changes a folder it made (it leaves a marker file there), refuses one with
  changes of its own, and never overwrites a command in `--bin` it did not
  write.

### Removing it

`scripts/uninstall.sh` takes away what `install.sh` put down. It is also in the
installed folder:

```sh
sh ~/.local/share/agent-platform/scripts/uninstall.sh
```

- It first lists what it will remove. Then it runs `annex uninstall` for the
  service, and deletes the `annex` and `annex-core` commands and the folder with
  the code. Give `--dir` and `--bin` (or `ORIEL_DIR` and `ORIEL_BIN`) again if
  you installed with them. Stop a core you started with `annex-core` yourself
  first.
- It only removes the folder with the installer's marker, and a command the
  installer wrote for that folder. A file of someone else's with the same name
  stays, and so does a service that starts another core, the own-account service
  and the tunnel's service; it names each one it leaves.
- It stops, with nothing removed, when the service cannot be removed, or when
  the folder with the code holds files or changes of your own (such as a config
  or a data folder you put there). Move those away first.
- **Your data stays**: `~/.annex`, `~/annex-files` and the service's keys in
  `~/.config/annex/env`. With `--data` it lists those too and deletes them, with
  the service's logs, only after you type `delete`. The desktop app uses the
  same `~/.annex`. A config or data folder you keep elsewhere is never touched.
- `~/.annex` also holds your [stored secrets](SECRETS.md) with their key, the
  profiles of [jobs' browsers](BROWSER.md) and the tokens of paired phones. A
  phone keeps its own copy, which opens nothing afterwards: sign out in the app.
  If another core keeps secrets elsewhere, the script names that folder: the list
  that hides it from agents goes with `~/.annex`, until that core starts again.
- The [network hub](../network/README.md) has its own installer and account. The
  script names it and leaves it.
- It can be run again, also after it was cut off. It refuses to run as root.
- There is no install script for Windows, so there is none to undo; see
  [Windows](#windows) for `annex uninstall --system`.

## Docker

To run the ready-made image, see [CONTAINER.md](CONTAINER.md). This section is about building it yourself, and how it is
put together.

The repository has a `Dockerfile`, a `compose.yaml` and a `.dockerignore`. The
image is built in stages from `node:22-bookworm-slim`, pinned by digest in the
two `FROM` lines of the `Dockerfile` (Dependabot's `docker` entry updates
both): the first builds the core, its libraries, the provider adapters
and the web app, the second installs only their runtime dependencies, and
the last holds just what was built and those dependencies, owned by
root and run as the user `annex` (uid 10001, no shell).

```sh
docker compose up -d --build
```

Open `http://127.0.0.1:4400`. Two environment variables change the compose file: `ANNEX_PORT` is the host port on `127.0.0.1` (default `4400`; set but empty, Docker picks a random free loopback port, see `docker compose port annex 4400`) and `ANNEX_IMAGE` is the image tag (default `annex-core:local`). The defaults are the safe ones:

| Setting | Default |
|---|---|
| Auth | `server.auth: token`, from `docker/image-config.yaml`, which the image copies to `/etc/annex/config.yaml`. The image and the compose file never turn it off, and the core would refuse `auth: off` with a non-loopback host anyway |
| Data | The named volume `annex-data`, mounted at `/var/lib/annex`. The data directory is `/var/lib/annex/data` and the core's own folder (sessions, providers) is `/var/lib/annex/.annex`, because `HOME` is `/var/lib/annex` |
| Network | Published as `127.0.0.1:4400:4400`: only this machine reaches it. The core listens on `0.0.0.0` inside the container, which is why the publishing address matters |
| Host files | No folder of the host is mounted, and the Docker socket is not mounted |
| Container | Read-only root filesystem (with a 64 MB `tmpfs` on `/tmp`), `cap_drop: ALL`, `no-new-privileges`, a Docker `init` process, restart `unless-stopped` |
| Health | A Docker healthcheck calls `/api/health` from inside on the port in `ANNEX_HEALTH_PORT` (default `4400`, set in the `Dockerfile`). If you mount a config with another `server.port`, change the container side of `ports` too and add `environment:` with `ANNEX_HEALTH_PORT` set to that port. `docker compose ps` shows `healthy` |
| Skill store | The image holds the built-in skill store at `/opt/annex/skill-store`, where the core looks for it |

**The owner token** lives in the volume and is made on the first start:

```sh
docker compose exec annex cat /var/lib/annex/data/owner-token
```

Use it as `ANNEX_TOKEN` for the `annex` client, or to sign in to the web app.
Keep it out of shell history on a shared machine: `docker compose exec` prints
it only to your terminal. Deleting the volume (`docker compose down -v`)
deletes the token and all the data.

**Other devices and a proxy.** Publishing on `0.0.0.0` or a LAN address is a
choice you make in `compose.yaml` (`ports`). The core answers only to
`localhost`, `127.0.0.1` and `[::1]` Host names, so a name or address you open
it by also goes in `server.allowedHosts` (see [API.md](API.md)) or in the
environment variable `ANNEX_ALLOWED_HOSTS`, split by commas, and a proxy in
front of it must send `X-Forwarded-For`. Put the proxy on https. Do this with that
variable or a config file of your own (below), not by editing the image.

Before you publish beyond this machine, know what it means:

- `-p 4400:4400` (or `"4400:4400"` in `ports`) with no address publishes on
  every interface, and Docker's published ports bypass `ufw` and `firewalld`,
  so those firewalls do not protect it. Name the address, as the compose file
  does with `127.0.0.1`.
- Publishing on the LAN sends the owner token over plain http. Put https in
  front of it before you do.
- The Host check only stops browsers (DNS rebinding). On the LAN only the token
  protects the API.
- The owner-local features are off in the container. `annex setup --tunnel`
  and the allowed-hosts route answer 403, and the config is read-only, so add
  names by editing a mounted config. `annex chat` with a folder that is not on
  the list is refused.
- Never mount `/var/run/docker.sock` to turn on `tasks.container`: that is root
  on the host.

**Your own config and a work folder.** Nothing is mounted by default. To
change settings, or to give the coding agent a repository to work on, add
mounts under `volumes` in `compose.yaml`:

```yaml
    volumes:
      - annex-data:/var/lib/annex
      - ./config.yaml:/etc/annex/config.yaml:ro
      - /srv/annex-work:/work
```

A config file you mount replaces the image's, so keep `server.host: 0.0.0.0`
(or the published port will not answer), `server.auth: token` and
`dataDir: /var/lib/annex/data`. Point `tasks.workspace` at `/work/<repo>`. The
container user is uid 10001, so that folder must be writable by it
(`chown -R 10001 /srv/annex-work`, or an ACL), and everything the agent writes
there is written as that user. Mounting a folder is giving the container that
folder: choose one that holds only what the agent may change. The image has no
`git`, so the coding agent also needs an image built with it (add `git` to the
last stage of the `Dockerfile`). Provider keys named by `apiKeyEnv` go in
`environment:` or `env_file:` in `compose.yaml`.

**No sandbox for unattended commands.** The jail that runs commands nobody is
watching (scheduled jobs, Telegram, skills) is bubblewrap on Linux. A normal
container cannot run it: with Docker's default seccomp profile and every
capability dropped, `bwrap` stops with "No permissions to create new
namespace" (tried on Debian 13 with Docker 26 by installing it in a copy of the
image). The image does not contain `bwrap`, and the core checks that the
sandbox works before it uses it. Without one it refuses such commands and runs nothing: a tool call
that needs the jail gets "This needs a sandbox ... so nothing was run", and
`Sandbox` in the status shows "No sandbox here". Commands you approve yourself
in a coding task are a separate path and are not jailed on any system. Do not
loosen the container (`--privileged`, `seccomp=unconfined`, extra
capabilities) to make bubblewrap work: that removes the walls the container
gives you. For unattended commands use [`annex install --system`](#own-account-annex-install---system)
on the host instead.

**Checking it.** `scripts/check-docker.sh` runs `compose.yaml` itself, under
its own project name, image tag and volume (`annex-check-<id>`, `annex-core:check-<id>` and `annex-check-<id>_annex-data`) and on a
free port Docker picks on `127.0.0.1`, so it can run twice at once and never
touches your own containers. It checks: health answers 200, an API call
without a token gets 401 and with the owner token 200, the process is not root,
both provider adapters and the libraries load, and the token survives a restart. On exit it removes the container, the volume
and the image it made, and prints the container logs on a failure. Every
request has a 3 second limit and the token is sent through stdin, not the
command line. CI runs it in the `docker` job, limited to 15 minutes.

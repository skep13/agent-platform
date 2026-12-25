#!/bin/sh
# Installs the personal agent's core and the `annex` command for this user, from source.
#
# Run it again to update. It never uses sudo, and it only changes the folder it made.
# Linux and macOS. Needs git, and Node 22 or newer with npm.
set -eu

REPO="${ORIEL_REPO:-https://github.com/skep13/agent-platform.git}"
REF="${ORIEL_REF:-main}"
DIR="${ORIEL_DIR:-$HOME/.local/share/agent-platform}"
BIN="${ORIEL_BIN:-$HOME/.local/bin}"
CONFIG_HOME="$HOME/.annex"
WORKSPACE="$HOME/annex-files"
PORT="${ORIEL_PORT:-4400}"
TRY_SECONDS="${ORIEL_TRY_SECONDS:-600}"
SERVICE=0
TRY=0
MARK=".installed-by-install-sh"

READ_PORT='
import { readFileSync } from "node:fs";
import { parse } from "yaml";
const port = String(parse(readFileSync(process.argv[1], "utf8"))?.server?.port ?? 4400);
if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) throw new Error("server.port must be a whole number from 1 to 65535");
console.log(port);
'

READ_CONFIG='import { loadConfig } from "./dist/config.js"; loadConfig();'

TRY_CORE='
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
const [, home, seconds] = process.argv;
const port = await new Promise((done) => { const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => done(port)); }); });
writeFileSync(`${home}/config.yaml`, `server:\n  host: 127.0.0.1\n  port: ${port}\n  auth: token\ndataDir: ./data\n`);
const core = spawn(process.execPath, ["dist/main.js"], { env: { PATH: process.env.PATH, HOME: home, AGENT_PLATFORM_CONFIG: `${home}/config.yaml` }, stdio: ["ignore", "ignore", "pipe"] });
let said = "", over = false;
core.stderr.on("data", (d) => { said = (said + d).slice(-2000); });
core.once("exit", () => { over = true; });
let ok = false;
for (const end = Date.now() + Number(seconds) * 1000; Date.now() < end && !ok && !over; ) {
  await new Promise((r) => setTimeout(r, 500));
  ok = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false);
}
const why = over ? "" : `no answer within ${seconds} seconds\n`;
core.kill();
if (!over) await new Promise((r) => { core.once("exit", r); setTimeout(() => { core.kill("SIGKILL"); r(); }, 5000).unref(); });
if (!ok) { console.error(why + said.trim()); process.exit(1); }
'

is_waiting_for_a_sign_in() { [ "$(uname -s)" = Darwin ] && ! launchctl print "gui/$(id -u)/ai.annex.core" >/dev/null 2>&1; }

say() { printf '%s\n' "$*"; }
fail() { printf 'install: %s\n' "$*" >&2; exit 1; }

plain() { # what, path: it goes into the commands and the config, where these characters mean something else
  case "$2" in
    /*) ;;
    *) fail "$1 must be an absolute path" ;;
  esac
  case "$2" in
    *[\"\$\`\\]* | *"
"*) fail "$1 may not hold quotes, dollar signs, backquotes, backslashes or line breaks: $2" ;;
  esac
}

usage() {
  cat <<EOF
Usage: install.sh [--service] [--try] [--dir DIR] [--ref REF] [--bin DIR]

  --service   start the core on login (annex install: a LaunchAgent or a systemd user unit)
  --try       start the new version once on the side, and only put it in place if it answers
  --dir DIR   where the code goes (default ~/.local/share/agent-platform; ORIEL_DIR)
  --ref REF   the branch or tag to install (default main; ORIEL_REF)
  --bin DIR   where the annex and annex-core commands go (default ~/.local/bin; ORIEL_BIN)

The config is ~/.annex/config.yaml, written only when missing (the desktop app uses the same
file). Chats work in ~/annex-files. Run it again to update to the newest REF.
EOF
}

discard_work() {
  rm -rf "$WORK"
  git -C "$DIR" worktree prune
}

# Reads your config with the new version, then starts it once with an empty home and a free port.
try_work() {
  say "Trying the new version"
  if [ -f "$CONFIG" ]; then
    (cd "$WORK/packages/core" && AGENT_PLATFORM_CONFIG="$CONFIG" "$NODE" --input-type=module -e "$READ_CONFIG") || fail "the new version cannot read $CONFIG. Nothing was changed."
  fi
  TRIAL="$(mktemp -d)"
  if ! (cd "$WORK/packages/core" && HOME="$TRIAL" "$NODE" --input-type=module -e "$TRY_CORE" "$TRIAL" "$TRY_SECONDS"); then
    rm -rf "$TRIAL"
    fail "the new version did not start. Nothing was changed."
  fi
  rm -rf "$TRIAL"
}

put_work_in_place() {
  git -C "$DIR" checkout --quiet --detach FETCH_HEAD
  (cd "$WORK" && find . -type d \( -name node_modules -o -name dist \) -prune -print) | while IFS= read -r built; do
    mkdir -p "$(dirname "$DIR/$built")"
    [ ! -e "$DIR/$built" ] || mv "$DIR/$built" "$WORK/$built.replaced"
    mv "$WORK/$built" "$DIR/$built"
  done
}

# Everything runs from main, called on the last line, so a download that is cut off does nothing.
main() {
while [ $# -gt 0 ]; do
  case "$1" in
    --service) SERVICE=1 ;;
    --try) TRY=1 ;;
    --dir) [ $# -ge 2 ] || fail "--dir needs a folder"; DIR="$2"; shift ;;
    --ref) [ $# -ge 2 ] || fail "--ref needs a branch or tag"; REF="$2"; shift ;;
    --bin) [ $# -ge 2 ] || fail "--bin needs a folder"; BIN="$2"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; fail "unknown option $1" ;;
  esac
  shift
done

[ "$(id -u)" != 0 ] || fail "run this as yourself, not as root. It installs for your own user and never needs sudo."
case "$(uname -s)" in
  Linux|Darwin) ;;
  *) fail "this script is for Linux and macOS. On Windows, follow docs/SERVICE.md, under Windows." ;;
esac
plain "HOME" "$HOME"
plain "--dir" "$DIR"
plain "--bin" "$BIN"
CONFIG="${AGENT_PLATFORM_CONFIG:-$CONFIG_HOME/config.yaml}"
case "$CONFIG" in
  /*) ;;
  *) CONFIG="$DIR/packages/core/$CONFIG" ;;
esac
plain "AGENT_PLATFORM_CONFIG" "$CONFIG"
case "$REF" in "" | -* | *:*) fail "--ref must be a branch or tag, not \"$REF\"" ;; esac
case "$REPO" in "" | -*) fail "ORIEL_REPO must be a repository address" ;; esac
case "$PORT" in "" | 0* | *[!0-9]* | ??????*) PORT=0 ;; esac
case "$TRY_SECONDS" in "" | 0* | *[!0-9]* | ?????*) fail "ORIEL_TRY_SECONDS must be a whole number from 1 to 9999" ;; esac
[ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || fail "ORIEL_PORT must be a whole number from 1 to 65535"

# ---- what it needs
command -v git >/dev/null 2>&1 || fail "git is not installed. Install it, then run this again."
command -v node >/dev/null 2>&1 || fail "Node is not installed. Install Node 22 or newer (https://nodejs.org), then run this again."
command -v npm >/dev/null 2>&1 || fail "npm is not installed. It comes with Node from https://nodejs.org."
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 22 ] 2>/dev/null || fail "Node $(node -v) is too old. Install Node 22 or newer, then run this again."
NODE="$(command -v node)"
plain "The path of node" "$NODE"

# ---- the code
WORK="$DIR"
if [ -e "$DIR" ]; then
  [ -f "$DIR/$MARK" ] || fail "$DIR already exists and this script did not make it. Move it away, or pick another folder with --dir."
  [ -z "$(git -C "$DIR" status --porcelain --untracked-files=no)" ] || fail "$DIR has changes of its own. Commit or remove them first; this script will not overwrite them."
  say "Updating $DIR to $REF"
  git -C "$DIR" fetch --quiet --tags origin "$REF"
  WORK="$(mktemp -d "$DIR.new.XXXXXX")"
  trap discard_work EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP
  git -C "$DIR" worktree add --quiet --detach "$WORK" FETCH_HEAD
else
  say "Downloading into $DIR"
  mkdir -p "$(dirname "$DIR")"
  git clone --quiet "$REPO" "$DIR"
  printf '%s\n' "$BIN" > "$DIR/$MARK"
  # Keep the marker out of `git status` without touching the repository's own .gitignore.
  printf '%s\n' "$MARK" >> "$DIR/.git/info/exclude"
  git -C "$DIR" fetch --quiet --tags origin "$REF"
  git -C "$DIR" checkout --quiet --detach FETCH_HEAD
fi
say "Installing packages (this takes a minute)"
(cd "$WORK" && npm ci --no-audit --no-fund --update-notifier=false --loglevel=error)
say "Building"
(cd "$WORK" && npm run build --silent >/dev/null)
if [ -f "$CONFIG" ]; then
  PORT="$(cd "$WORK/packages/core" && "$NODE" --input-type=module -e "$READ_PORT" "$CONFIG")" || fail "cannot read server.port from $CONFIG. Correct that file, then run this again."
fi
[ "$TRY" = 0 ] || try_work
[ "$WORK" = "$DIR" ] || put_work_in_place
printf '%s\n' "$BIN" > "$DIR/$MARK" # an update starts from here

# ---- the commands
mkdir -p "$BIN"
write_command() { # name, script
  target="$BIN/$1"
  if { [ -e "$target" ] || [ -L "$target" ]; } && ! grep -q "$MARK" "$target" 2>/dev/null; then
    fail "$target already exists and this script did not make it. Remove it, or pick another folder with --bin."
  fi
  printf '%s\n' "$2" > "$target"
  chmod 755 "$target"
}
# The config and data folder default to ~/.annex, so the commands work from any folder.
write_command annex "#!/bin/sh
# $MARK: the annex command from $DIR. Run install.sh again to update.
: \"\${AGENT_PLATFORM_CONFIG:=$CONFIG}\"
: \"\${ANNEX_INSTALL_DATA_DIR:=$CONFIG_HOME/data}\"
: \"\${ANNEX_SERVER:=http://127.0.0.1:$PORT}\"
export AGENT_PLATFORM_CONFIG ANNEX_INSTALL_DATA_DIR ANNEX_SERVER
exec \"$NODE\" \"$DIR/packages/cli/dist/main.js\" \"\$@\""
write_command annex-core "#!/bin/sh
# $MARK: starts the core from $DIR in this terminal. Ctrl-C stops it.
: \"\${AGENT_PLATFORM_CONFIG:=$CONFIG}\"
export AGENT_PLATFORM_CONFIG
cd \"$DIR/packages/core\" && exec \"$NODE\" dist/main.js \"\$@\""

# ---- the config, only when missing
if [ -n "${AGENT_PLATFORM_CONFIG:-}" ]; then
  say "Using your AGENT_PLATFORM_CONFIG ($AGENT_PLATFORM_CONFIG); not writing a config."
elif [ -e "$CONFIG" ]; then
  say "Keeping your config at $CONFIG"
else
  mkdir -p "$CONFIG_HOME"
  chmod 700 "$CONFIG_HOME"
  if [ ! -e "$WORKSPACE" ] || [ -z "$(ls -A "$WORKSPACE" 2>/dev/null | grep -vx '\.git')" ]; then
    mkdir -p "$WORKSPACE"
    # Chats need a git repository with a commit to make their working copies from.
    git -C "$WORKSPACE" -c init.defaultBranch=main init --quiet
    git -C "$WORKSPACE" rev-parse --quiet --verify HEAD >/dev/null ||
      git -C "$WORKSPACE" -c user.name=Annex -c user.email=annex@localhost -c commit.gpgsign=false -c core.hooksPath=/dev/null commit --quiet --allow-empty -m "Start"
  fi
  (umask 077 && cat > "$CONFIG") <<EOF
# Written by install.sh. Edit freely; see config.example.yaml in $DIR for every setting.
# install.sh only writes this file when it is missing.

server:
  host: 127.0.0.1
  port: $PORT
  auth: token

dataDir: ./data

tasks:
  # The folder chats and jobs work in. Point it at a git repository for coding jobs.
  workspace: "$WORKSPACE"

providers:
  - id: local
    baseUrl: http://127.0.0.1:11434/v1   # Ollama; add your own model servers or keys here
    data: local-only
EOF
  say "Wrote $CONFIG"
fi

# ---- start on login
if [ "$SERVICE" = 1 ]; then
  say "Starting the core on login"
  "$BIN/annex" install
fi

# ---- next steps
say ""
say "Installed. Commands: $BIN/annex and $BIN/annex-core"
case ":$PATH:" in
  *":$BIN:"*) ;;
  *)
    case "${SHELL:-}" in
      */zsh) profile="~/.zprofile" ;;
      *) profile="~/.profile" ;;
    esac
    say "Add $BIN to your PATH to use them by name, for example: echo 'export PATH=\"$BIN:\$PATH\"' >> $profile" ;;
esac
if [ "$SERVICE" = 1 ] && is_waiting_for_a_sign_in; then
  say "The core starts when you sign in at this Mac's screen. To start it now, in this terminal: annex-core"
elif [ "$SERVICE" = 1 ]; then
  say "The core runs in the background now. Open http://127.0.0.1:$PORT and sign in with: annex open"
else
  say "Start the core:      annex-core        (or: annex install, to start it on login)"
  say "Then open the app:   annex open"
fi
say "Code in a folder:    cd your-project && annex code"
say "Models: edit $CONFIG (an Ollama on this machine is set up already)."
}

main "$@"

#!/bin/sh
set -eu

DIR="${ORIEL_DIR:-$HOME/.local/share/agent-platform}"
BIN="${ORIEL_BIN:-$HOME/.local/bin}"
CONFIG_HOME="$HOME/.annex"
WORKSPACE="$HOME/annex-files"
MARK=".installed-by-install-sh"
CLI="packages/cli/dist/main.js"
CORE="packages/core/dist/main.js"
SYSTEM_SERVICES="/etc/systemd/system/annex.service /Library/LaunchDaemons/ai.annex.core.plist"
HUB_SERVICE="/etc/systemd/system/agent-room.service"
CONFIRMATION="delete"
DATA=0

say() { printf '%s\n' "$*"; }
fail() { printf 'uninstall: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<USAGE
Usage: uninstall.sh [--dir DIR] [--bin DIR] [--data]

Removes what install.sh put down: the service that starts the core on login, the annex and
annex-core commands, and the folder with the code. It says what it will remove first, and
leaves alone what install.sh did not make. It can be run again.

  --dir DIR   where the code is (default ~/.local/share/agent-platform; ORIEL_DIR)
  --bin DIR   where the commands are (default ~/.local/bin; ORIEL_BIN)
  --data      also delete your own data: ~/.annex with your config, tokens, stored secrets,
              chats and jobs, ~/annex-files with your work, and the service's keys and logs. It asks first.
USAGE
}

plain() {
  case "$2" in
    /*) ;;
    *) fail "$1 must be an absolute path" ;;
  esac
  case "$2" in
    *"
"*) fail "$1 may not hold line breaks" ;;
  esac
}

exists() { [ -e "$1" ] || [ -L "$1" ]; }

is_own_command() {
  [ -f "$1" ] && [ ! -L "$1" ] && sed -n 2p "$1" | grep -qF "# $MARK: " && grep -qF "$DIR/$2" "$1"
}

is_own_folder() { [ -d "$DIR" ] && [ ! -L "$DIR" ] && [ -f "$DIR/$MARK" ]; }

as_the_service_file_writes_it() {
  case "$SERVICE_FILE" in
    *.plist) printf '%s' "$1" | sed "s/&/\\&amp;/g; s/</\\&lt;/g; s/>/\\&gt;/g; s/'/\\&apos;/g" ;;
    *) printf '%s' "$1" | sed 's/%/%%/g' ;;
  esac
}

service_starts_this_core() {
  grep -qF "$(as_the_service_file_writes_it "$DIR/$CORE")" "$SERVICE_FILE" && return 0
  real="$(cd "$DIR" 2>/dev/null && pwd -P)" || return 1
  grep -qF "$(as_the_service_file_writes_it "$real/$CORE")" "$SERVICE_FILE"
}

files_of_your_own() {
  [ -e "$DIR/.git" ] || { find "$DIR" -mindepth 1 -maxdepth 1 ! -name "$MARK"; return; }
  changes="$(git --no-optional-locks -C "$DIR" status --porcelain --untracked-files=all --ignored=matching)" || fail "cannot tell whether $DIR holds files of your own, since git cannot read it. Look into it and delete it yourself."
  printf '%s\n' "$changes" | grep -vE "^( D|D )|^!! (.*/)?(node_modules|dist|\.DS_Store|$MARK)/?\$" || true
}

stores_elsewhere() {
  for entry in "$CONFIG_HOME"/secret-stores/*.json; do
    [ -f "$entry" ] && [ -r "$entry" ] || continue
    store="$(sed -n 's/^{"dataDir":"\([^"\\]*\)".*/\1/p' "$entry")"
    case "$store" in
      "" | "$CONFIG_HOME" | "$CONFIG_HOME"/*) ;;
      *) [ ! -e "$store/secrets" ] || printf '%s\n' "$store/secrets" ;;
    esac
  done
}

announce() {
  exists "$2" || return 0
  say "  $2 ($1)"
}

delete() {
  exists "$1" || return 0
  rm -rf "$1"
  say "Removed $1"
}

delete_code() {
  find "$DIR" -mindepth 1 -maxdepth 1 ! -name "$MARK" ! -name .git -exec rm -rf {} +
  rm -rf "$DIR/.git"
  delete "$DIR"
}

run_annex_uninstall() {
  if [ "$HAS_ANNEX" = 1 ]; then
    "$BIN/annex" uninstall
  elif [ "$HAS_CODE" = 1 ] && [ -f "$DIR/$CLI" ]; then
    node "$DIR/$CLI" uninstall
  else
    return 1
  fi
}

remove_service() {
  if [ "$HAS_SERVICE" = 0 ] && exists "$SERVICE_FILE"; then return; fi
  if run_annex_uninstall; then return; fi
  [ "$HAS_SERVICE" = 0 ] || fail "annex uninstall did not run through, so nothing else was removed. Correct what it says above and run this again, or remove the service yourself: $BY_HAND"
  say "annex uninstall did not run; there is no service to remove."
}

main() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --dir) [ $# -ge 2 ] || fail "--dir needs a folder"; DIR="$2"; shift ;;
      --bin) [ $# -ge 2 ] || fail "--bin needs a folder"; BIN="$2"; shift ;;
      --data) DATA=1 ;;
      -h|--help) usage; exit 0 ;;
      *) usage >&2; fail "unknown option $1" ;;
    esac
    shift
  done

  [ "$(id -u)" != 0 ] || fail "run this as yourself, not as root. It removes what install.sh made for your own user."
  case "$(uname -s)" in
    Linux) SERVICE_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/annex.service"; BY_HAND="systemctl --user disable --now annex.service, then delete $SERVICE_FILE"; TUNNEL_FILE="${SERVICE_FILE%.service}-tunnel.service" ;;
    Darwin) SERVICE_FILE="$HOME/Library/LaunchAgents/ai.annex.core.plist"; BY_HAND="launchctl bootout gui/$(id -u)/ai.annex.core, then delete $SERVICE_FILE"; TUNNEL_FILE="$HOME/Library/LaunchAgents/ai.annex.tunnel.plist" ;;
    *) fail "this script is for Linux and macOS, like install.sh." ;;
  esac
  SERVICE_KEYS="${XDG_CONFIG_HOME:-$HOME/.config}/annex/env"
  SERVICE_LOGS="$HOME/Library/Logs/annex"
  plain "HOME" "$HOME"
  plain "--dir" "$DIR"
  plain "--bin" "$BIN"
  cd /

  HAS_CODE=0 HAS_ANNEX=0 HAS_ANNEX_CORE=0 HAS_SERVICE=0 HAS_DATA=0
  if is_own_folder; then HAS_CODE=1; fi
  if is_own_command "$BIN/annex" "$CLI"; then HAS_ANNEX=1; fi
  if is_own_command "$BIN/annex-core" "packages/core"; then HAS_ANNEX_CORE=1; fi
  if [ -f "$SERVICE_FILE" ] && service_starts_this_core; then HAS_SERVICE=1; fi
  if [ "$DATA" = 1 ]; then
    for path in "$CONFIG_HOME" "$WORKSPACE" "$SERVICE_KEYS" "$SERVICE_LOGS"; do
      if exists "$path"; then HAS_DATA=1; fi
    done
  fi

  [ "$HAS_CODE" = 1 ] || ! exists "$DIR" || say "Leaving $DIR alone: install.sh did not make it."
  [ "$HAS_ANNEX" = 1 ] || ! exists "$BIN/annex" || say "Leaving $BIN/annex alone: it is not the command install.sh wrote for $DIR."
  [ "$HAS_ANNEX_CORE" = 1 ] || ! exists "$BIN/annex-core" || say "Leaving $BIN/annex-core alone: it is not the command install.sh wrote for $DIR."
  [ "$HAS_SERVICE" = 1 ] || ! exists "$SERVICE_FILE" || say "Leaving $SERVICE_FILE alone: it does not start the core in $DIR."
  ! exists "$TUNNEL_FILE" || say "Leaving $TUNNEL_FILE alone: annex setup made it for your tunnel, and it goes on until you stop it."
  for file in $SYSTEM_SERVICES; do
    [ ! -e "$file" ] || say "Leaving the own-account service alone ($file). To remove it: sudo annex uninstall --system"
  done
  [ ! -e "$HUB_SERVICE" ] || say "Leaving the network hub alone ($HUB_SERVICE): network/deploy/install.sh made it, under an account of its own."
  if [ "$HAS_DATA" = 1 ]; then
    stores_elsewhere | while IFS= read -r store; do
      say "Leaving the secrets in $store alone: they are outside $CONFIG_HOME, which holds the list that hides them from agents. Delete them there, or start the core that uses them once more."
    done
  fi
  case "$HAS_CODE$HAS_ANNEX$HAS_ANNEX_CORE$HAS_SERVICE$HAS_DATA" in
    00000) say "Nothing to remove."; exit 0 ;;
  esac

  if [ "$HAS_CODE" = 1 ]; then
    OWN="$(files_of_your_own)"
    [ -z "$OWN" ] || fail "$DIR holds files that install.sh did not put there. Move them away or delete them, then run this again. Nothing was removed.
$OWN"
  fi

  say "This removes:"
  [ "$HAS_SERVICE" = 0 ] || announce "the service that starts the core on login" "$SERVICE_FILE"
  [ "$HAS_ANNEX" = 0 ] || announce "the command" "$BIN/annex"
  [ "$HAS_ANNEX_CORE" = 0 ] || announce "the command" "$BIN/annex-core"
  [ "$HAS_CODE" = 0 ] || announce "the code" "$DIR"
  if [ "$HAS_DATA" = 1 ]; then
    say "And your own data, which nothing can bring back:"
    announce "your config, tokens, stored secrets with their key, chats, notes and jobs; the desktop app uses it too" "$CONFIG_HOME"
    announce "the folder chats work in, with everything in it" "$WORKSPACE"
    announce "the keys you gave the service" "$SERVICE_KEYS"
    announce "the service's logs" "$SERVICE_LOGS"
    printf 'Type "%s" to go on: ' "$CONFIRMATION"
    answer=""
    read -r answer || true
    say ""
    [ "$answer" = "$CONFIRMATION" ] || fail "nothing was removed."
  fi

  [ "$HAS_CODE$HAS_ANNEX$HAS_SERVICE" = 000 ] || remove_service
  [ "$HAS_ANNEX" = 0 ] || delete "$BIN/annex"
  [ "$HAS_ANNEX_CORE" = 0 ] || delete "$BIN/annex-core"
  [ "$HAS_CODE" = 0 ] || delete_code
  if [ "$HAS_DATA" = 1 ]; then
    for path in "$CONFIG_HOME" "$WORKSPACE" "$SERVICE_KEYS" "$SERVICE_LOGS"; do delete "$path"; done
  else
    for path in "$CONFIG_HOME" "$WORKSPACE" "$SERVICE_KEYS"; do
      if exists "$path"; then say "Kept your data in $path"; fi
    done
  fi
  say "Done."
  exit 0
}

main "$@"

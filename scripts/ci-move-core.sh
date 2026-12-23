#!/bin/bash
set -euo pipefail
[ "${CI:-}" = "true" ] || { echo "Refusing to run outside CI."; exit 1; }
[ "${RUNNER_OS:-}" = "macOS" ] || { echo "Refusing to run outside a macOS runner."; exit 1; }

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
MOVE_SCRIPT="$SCRIPT_DIR/move-core-to-agent.sh"
OWNER="$(id -un)"
OWNER_HOME="/Users/$OWNER"
AGENT=agent
AGENT_HOME="/Users/$AGENT"
SHARED=/Users/Shared/agent-work
DAEMON=/Library/LaunchDaemons/com.annex.core.plist
LOGIN_PLIST="$OWNER_HOME/Library/LaunchAgents/com.annex.core.plist"
PORT=4400
TOKEN=ci-owner-token

fail() { echo "FAIL: $*" >&2; exit 1; }
expect() { local what="$1"; shift; "$@" >/dev/null 2>&1 || fail "$what"; echo "ok: $what"; }
expect_not() { local what="$1"; shift; if "$@" >/dev/null 2>&1; then fail "$what"; fi; echo "ok: $what"; }
mode_of() { sudo stat -f '%Lp' "$1"; }
owner_of() { sudo stat -f '%Su:%Sg' "$1"; }
expect_mode() { [ "$(mode_of "$1")" = "$2" ] || fail "mode of $1 is $(mode_of "$1"), want $2"; echo "ok: $1 mode $2"; }
expect_owner() { [ "$(owner_of "$1")" = "$2" ] || fail "owner of $1 is $(owner_of "$1"), want $2"; echo "ok: $1 owned by $2"; }
core_answers() { printf 'header = "authorization: Bearer %s"\n' "$TOKEN" | curl -fsS -K - -o /dev/null "http://127.0.0.1:$PORT/api/chats"; }
core_process_user() { local pid; pid=$(pgrep -f "$AGENT_HOME/agent-platform/packages/core/dist/main.js" | head -1) || true; [ -n "$pid" ] && ps -o user= -p "$pid" | tr -d ' ' || true; }

create_agent_user() {
  sudo dscl . -create "/Users/$AGENT"
  sudo dscl . -create "/Users/$AGENT" UserShell /bin/zsh
  sudo dscl . -create "/Users/$AGENT" UniqueID 650
  sudo dscl . -create "/Users/$AGENT" PrimaryGroupID 20
  sudo dscl . -create "/Users/$AGENT" NFSHomeDirectory "$AGENT_HOME"
  sudo mkdir -p "$AGENT_HOME"
  sudo chown "$AGENT:staff" "$AGENT_HOME"
}

write_fake_install() {
  local app="$OWNER_HOME/agent-platform"
  mkdir -p "$app/packages/core/dist" "$app/packages/cli/dist" "$app/apps/web/dist" "$app/node_modules" "$app/data" "$OWNER_HOME/.annex" "$OWNER_HOME/Library/LaunchAgents"
  for library in registry router agents; do
    mkdir -p "$app/packages/$library/dist" "$app/node_modules/@agent-platform"
    echo "{\"name\":\"@agent-platform/$library\",\"type\":\"module\",\"main\":\"dist/index.js\"}" > "$app/packages/$library/package.json"
    echo "export {};" > "$app/packages/$library/dist/index.js"
    ln -s "../../packages/$library" "$app/node_modules/@agent-platform/$library"
  done
  cat > "$app/packages/core/dist/main.js" <<JS
import "@agent-platform/registry";
import "@agent-platform/router";
import "@agent-platform/agents";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
const token = readFileSync(new URL("../../../data/owner-token", import.meta.url), "utf8").trim();
createServer((req, res) => {
  const ok = req.headers.authorization === "Bearer " + token;
  res.writeHead(ok ? 200 : 401);
  res.end("[]");
}).listen($PORT, "127.0.0.1");
JS
  echo '{"type":"module"}' > "$app/package.json"
  echo '{"type":"module"}' > "$app/packages/core/package.json"
  echo '{"type":"module"}' > "$app/packages/cli/package.json"
  echo "$TOKEN" > "$app/data/owner-token"
  echo "workdir: $OWNER_HOME/work" > "$app/config.yaml"
  echo "fake" > "$app/packages/cli/dist/index.js"
  echo "fake" > "$app/apps/web/dist/index.html"
  echo "fake" > "$app/node_modules/marker"
  mkdir -p "$app/skill-store"
  echo "fake" > "$app/skill-store/marker"
  echo "fake-key" > "$OWNER_HOME/.annex/lab3-key"
  git -C "$app" init -q
  git -C "$app" add -A
  git -C "$app" -c user.name=ci -c user.email=ci@example.invalid commit -qm fake
  printf '<?xml version="1.0"?><plist version="1.0"><dict><key>Label</key><string>com.annex.core</string></dict></plist>\n' > "$LOGIN_PLIST"
}

install_node_at_homebrew_path() {
  [ -x /opt/homebrew/bin/node ] && return 0
  sudo mkdir -p /opt/homebrew/bin
  sudo cp "$(command -v node)" /opt/homebrew/bin/node
}

check_after_setup() {
  expect_mode "$OWNER_HOME" 700
  expect_mode "$AGENT_HOME" 700
  expect_mode "$AGENT_HOME/.annex" 700
  expect_mode "$AGENT_HOME/.annex/lab3-key" 600
  expect_owner "$AGENT_HOME/agent-platform" "$AGENT:staff"
  expect_owner "$AGENT_HOME/agent-platform/packages/core/dist/main.js" "$AGENT:staff"
  expect_owner "$AGENT_HOME/.annex/lab3-key" "$AGENT:staff"
  expect_owner "$SHARED" "$OWNER:staff"
  expect_mode "$SHARED" 700
  expect "shared folder grants $AGENT an ACL" bash -c "ls -lde '$SHARED' | grep -q 'user:$AGENT allow'"
  expect "shared folder grants $OWNER an ACL" bash -c "ls -lde '$SHARED' | grep -q 'user:$OWNER allow'"
  expect "config paths rewritten to the agent home" sudo grep -q "$AGENT_HOME/work" "$AGENT_HOME/agent-platform/config.yaml"
  expect_not "config no longer mentions the owner home" sudo grep -q "$OWNER_HOME/" "$AGENT_HOME/agent-platform/config.yaml"
  expect_owner "$DAEMON" root:wheel
  expect_mode "$DAEMON" 644
  expect "daemon plist is valid" plutil -lint "$DAEMON"
  expect "daemon is loaded" sudo launchctl print system/com.annex.core
  expect "login agent plist moved aside" test -f "$LOGIN_PLIST.off"
  expect_not "login agent plist no longer active" test -f "$LOGIN_PLIST"
  expect "core answers with the owner token" core_answers
  [ "$(core_process_user)" = "$AGENT" ] || fail "core process runs as '$(core_process_user)', want $AGENT"
  echo "ok: core process runs as $AGENT"
  expect_not "agent cannot list the owner home" sudo -u "$AGENT" /bin/ls "$OWNER_HOME"
  expect "agent git safe.directory set" bash -c "cd / && sudo -u $AGENT -H git config --global --get-all safe.directory"
}

check_after_undo() {
  expect_not "daemon plist removed" test -e "$DAEMON"
  expect_not "daemon unloaded" sudo launchctl print system/com.annex.core
  expect "login agent plist restored" test -f "$LOGIN_PLIST"
  expect_not "login agent plist backup gone" test -e "$LOGIN_PLIST.off"
  expect_not "core no longer answers" core_answers
  [ -z "$(core_process_user)" ] || fail "core process still running as $(core_process_user)"
  echo "ok: no core process left"
}

create_agent_user
write_fake_install
install_node_at_homebrew_path

sudo bash "$MOVE_SCRIPT"
check_after_setup

sudo bash "$MOVE_SCRIPT"
expect "second run still answers" core_answers
expect_owner "$DAEMON" root:wheel

sudo bash "$MOVE_SCRIPT" --undo
check_after_undo

sudo bash "$MOVE_SCRIPT" --undo
check_after_undo
echo "All move-core checks passed."

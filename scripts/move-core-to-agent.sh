#!/bin/bash
# Moves the Cteno core to the "agent" macOS user, so it cannot read the owner's files.
#   sudo bash move-core-to-agent.sh          set up (safe to run again: refreshes the program only)
#   sudo bash move-core-to-agent.sh --undo   go back to running as you
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
OWNER="${SUDO_USER:?run with sudo from your own account}"
AGENT=agent
id "$AGENT" >/dev/null
cd /   # commands run as "agent" fail if started from a folder it cannot read
O="/Users/$OWNER"; A="/Users/$AGENT"; OID=$(id -u "$OWNER")
DAEMON=/Library/LaunchDaemons/com.cteno.core.plist
LOGIN="$O/Library/LaunchAgents/com.cteno.core.plist"
SHARED=/Users/Shared/agent-work
as_owner() { sudo -u "$OWNER" "$@"; }
as_agent() { sudo -u "$AGENT" -H "$@"; }

back() {
  launchctl bootout system/com.cteno.core 2>/dev/null || true
  rm -f "$DAEMON"
  [ -f "$LOGIN.off" ] && mv "$LOGIN.off" "$LOGIN"
  launchctl bootstrap "gui/$OID" "$LOGIN" 2>/dev/null || true
}
if [ "${1:-}" = "--undo" ]; then back; echo "The core runs as $OWNER again."; exit 0; fi

echo "1/5 Closing your home folder to other users"
chmod 700 "$O"

echo "2/5 Copying the program, settings and lab3 key to $A"
# Cteno was called Annex. Retire the old service and carry its data over; the old folder name stays as a link.
launchctl bootout system/com.annex.core 2>/dev/null || true
rm -f /Library/LaunchDaemons/com.annex.core.plist
for H in "$O" "$A"; do
  if [ -d "$H/.annex" ] && [ ! -L "$H/.annex" ] && [ ! -e "$H/.cteno" ]; then mv "$H/.annex" "$H/.cteno" && ln -s "$H/.cteno" "$H/.annex"; fi
done
if [ ! -d "$A/agent-platform" ]; then
  rsync -a --exclude 'apps/desktop/src-tauri/target' --exclude 'data/sandboxes' --exclude 'data/core.log' --exclude 'data/tasks.json' "$O/agent-platform/" "$A/agent-platform/"
  [ -d "$O/cteno-demo-repo" ] && rsync -a "$O/cteno-demo-repo/" "$A/cteno-demo-repo/"
  mkdir -p "$A/.cteno"
  cp "$O/.cteno/lab3-key" "$A/.cteno/lab3-key"
  [ -f "$O/.cteno/mcp.json" ] && cp "$O/.cteno/mcp.json" "$A/.cteno/mcp.json"
  sed -i '' "s#$O/#$A/#g" "$A/agent-platform/config.yaml"
else
  rsync -a "$O/agent-platform/node_modules/" "$A/agent-platform/node_modules/"
  for p in packages/core packages/cli apps/web; do rsync -a --delete "$O/agent-platform/$p/dist/" "$A/agent-platform/$p/dist/"; done
  rsync -a --delete "$O/agent-platform/skill-store/" "$A/agent-platform/skill-store/"
  for p in package.json packages/core/package.json packages/cli/package.json; do cp "$O/agent-platform/$p" "$A/agent-platform/$p"; done
fi
mkdir -p "$A/.cteno"
chown -R "$AGENT:staff" "$A/agent-platform" "$A/.cteno"
[ -d "$A/cteno-demo-repo" ] && chown -R "$AGENT:staff" "$A/cteno-demo-repo"
chmod 700 "$A" "$A/.cteno"
[ -f "$A/.cteno/lab3-key" ] && chmod 600 "$A/.cteno/lab3-key"
as_agent git -C "$A/agent-platform" worktree prune

echo "3/5 Making the shared folder $SHARED"
mkdir -p "$SHARED"
chown "$OWNER:staff" "$SHARED"; chmod 700 "$SHARED"
for u in "$OWNER" "$AGENT"; do
  chmod +a "user:$u allow list,add_file,search,add_subdirectory,delete_child,readattr,writeattr,readextattr,writeextattr,readsecurity,read,write,append,execute,delete,file_inherit,directory_inherit" "$SHARED"
done
as_agent git config --global --replace-all safe.directory "$SHARED/*"

echo "4/5 Starting the core as $AGENT"
launchctl bootout "gui/$OID/com.cteno.core" 2>/dev/null || true
[ -f "$LOGIN" ] && mv "$LOGIN" "$LOGIN.off"
launchctl bootout system/com.cteno.core 2>/dev/null || true
cat > "$DAEMON" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.cteno.core</string>
  <key>UserName</key><string>$AGENT</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/caffeinate</string><string>-is</string>
    <string>/opt/homebrew/bin/node</string><string>$A/agent-platform/packages/core/dist/main.js</string>
  </array>
  <key>WorkingDirectory</key><string>$A/agent-platform</string>
  <key>EnvironmentVariables</key><dict>
    <key>HOME</key><string>$A</string>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>StandardOutPath</key><string>$A/agent-platform/data/core.log</string>
  <key>StandardErrorPath</key><string>$A/agent-platform/data/core.log</string>
</dict></plist>
PLIST
chown root:wheel "$DAEMON"; chmod 644 "$DAEMON"
sleep 2
launchctl bootstrap system "$DAEMON"

echo "5/5 Checking it answers"
for i in $(seq 1 20); do
  sleep 1
  if printf 'header = "authorization: Bearer %s"\n' "$(cat "$A/agent-platform/data/owner-token")" | curl -fsS -K - -o /dev/null http://127.0.0.1:4400/api/chats 2>/dev/null; then
    echo "Done. The core now runs as $AGENT. Put files you want it to work on in $SHARED."
    exit 0
  fi
done
echo "The core did not answer. Going back to how it was. Log: $A/agent-platform/data/core.log"
tail -15 "$A/agent-platform/data/core.log" || true
back
exit 1

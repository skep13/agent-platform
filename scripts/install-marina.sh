#!/bin/bash
# Puts the one-app Marina build into the core that runs as the "agent" user:
# the settings (Marina, Qwen4, Heretic and Claude in the model picker), the keys the
# Home panel and the Marina model need, the agent's notes, and the new program.
#
#   sudo bash scripts/install-marina.sh
#
# Safe to run again. The agent's old settings are kept as config.yaml.bak-<date>.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
OWNER="${SUDO_USER:?run with sudo from your own account}"
O="/Users/$OWNER"; A="/Users/agent"
HERE="$(cd "$(dirname "$0")" && pwd)"
STAMP=$(date +%Y%m%d-%H%M%S)

[ -d "$A/agent-platform" ] || { echo "The agent user has no copy yet: run scripts/move-core-to-agent.sh first."; exit 1; }

echo "1/4 Settings: Marina, Qwen4, Qwen4 Heretic and Claude"
cp "$A/agent-platform/config.yaml" "$A/agent-platform/config.yaml.bak-$STAMP"
sed "s#$O/#$A/#g" "$O/agent-platform/config.yaml" > "$A/agent-platform/config.yaml"

echo "2/4 Keys for Marina, Home Assistant and the Apple TV"
mkdir -p "$A/.annex"
for k in marina-bridge-token marina-api-key homeassistant-token atv-cast-token; do
  if [ -f "$O/.annex/$k" ]; then cp "$O/.annex/$k" "$A/.annex/$k"; chmod 600 "$A/.annex/$k"; else echo "   (no $k here, skipped)"; fi
done

echo "3/4 The agent's notes (the home skill and memory)"
mkdir -p "$A/.annex/skills"
[ -d "$O/.annex/skills/home" ] && rsync -a "$O/.annex/skills/home/" "$A/.annex/skills/home/"
if [ -f "$O/.annex/memory.md" ]; then
  touch "$A/.annex/memory.md"
  while IFS= read -r line; do
    grep -qxF -- "$line" "$A/.annex/memory.md" || printf '%s\n' "$line" >> "$A/.annex/memory.md"
  done < "$O/.annex/memory.md"
fi
chown -R agent:staff "$A/.annex" "$A/agent-platform/config.yaml"
chmod 700 "$A/.annex"

echo "4/4 The new program, and restarting the core"
bash "$HERE/move-core-to-agent.sh"

TOKEN=$(cat "$A/agent-platform/data/owner-token")
if printf 'header = "authorization: Bearer %s"\n' "$TOKEN" | curl -fsS -K - -o /dev/null http://127.0.0.1:4400/api/home 2>/dev/null; then
  echo "Home panel: Home Assistant answers."
else
  echo "Home panel: Home Assistant didn't answer yet (check $A/.annex/homeassistant-token)."
fi
echo "Done. Open Marina from the Dock."

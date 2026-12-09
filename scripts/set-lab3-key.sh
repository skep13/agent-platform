#!/bin/bash
# Saves the lab3 key privately and restarts the core, saying what happens at each step.
set -e
cd "$(dirname "$0")/.."
printf 'Paste the lab3 key, then press Return (nothing will show as you type): '
read -rs K; echo
[ -n "$K" ] || { echo "FAILED: no key entered."; exit 1; }
mkdir -p ~/.tether && printf '%s' "$K" > ~/.tether/lab3-key && chmod 600 ~/.tether/lab3-key
echo "Saved the key."
pkill -f "node packages/core/dist/main.js" || true
sleep 1
nohup caffeinate -i node packages/core/dist/main.js >> data/core.log 2>&1 &
sleep 5
if grep -a "provider lab3" data/core.log | tail -1 | grep -q "models"; then echo "DONE: lab3 is online. You can close this."; else echo "FAILED: lab3 did not come online. Last log lines:"; tail -5 data/core.log; fi

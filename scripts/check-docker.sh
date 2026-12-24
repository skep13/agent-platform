#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."

RUN_ID=$$-$RANDOM
PROJECT=annex-check-$RUN_ID
export ANNEX_IMAGE=annex-core:check-$RUN_ID
export ANNEX_PORT=
HEALTH_WAIT_ATTEMPTS=60
HEALTH_POLL_SECONDS=1
FAILURE_REPORTED=
CURL_TIMEOUT_SECONDS=3

compose() { docker compose -p "$PROJECT" -f compose.yaml "$@"; }
fail() { echo "FAIL: $*" >&2; FAILURE_REPORTED=1; exit 1; }
pass() { echo "ok: $*"; }
show_logs() { compose logs --no-color >&2 || true; }
base_url() { echo "http://$(compose port annex 4400)"; }
status_of() { curl -s --max-time "$CURL_TIMEOUT_SECONDS" -o /dev/null -w '%{http_code}' "$@"; }
status_with_token() {
  printf 'Authorization: Bearer %s\n' "$1" | status_of -H @- "$2"
}
wait_for_health() {
  local waited=0
  until [ "$(status_of "$(base_url)/api/health" || true)" = 200 ]; do
    waited=$((waited + 1))
    [ "$waited" -le "$HEALTH_WAIT_ATTEMPTS" ] || fail "/api/health did not answer 200 after $HEALTH_WAIT_ATTEMPTS attempts $1"
    sleep "$HEALTH_POLL_SECONDS"
  done
}
read_token() { compose exec -T annex cat /var/lib/annex/data/owner-token; }

cleanup() {
  local status=$?
  if [ "$status" -ne 0 ]; then
    [ -n "$FAILURE_REPORTED" ] || echo "FAIL: a command exited with status $status" >&2
    show_logs
  fi
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$ANNEX_IMAGE" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 143' TERM
trap 'exit 129' HUP
trap 'exit 130' INT

compose build --quiet >/dev/null
pass "image builds"

compose up -d >/dev/null
wait_for_health "after start"
pass "/api/health answers 200"

[ "$(status_of "$(base_url)/api/tasks")" = 401 ] || fail "/api/tasks without a token did not answer 401"
pass "/api/tasks without a token answers 401"

token=$(read_token)
[ -n "$token" ] || fail "no owner token in the volume"
[ "$(status_with_token "$token" "$(base_url)/api/tasks")" = 200 ] || fail "/api/tasks with the owner token did not answer 200"
pass "/api/tasks with the owner token answers 200"

user_id=$(compose exec -T annex id -u)
[ "$user_id" != 0 ] || fail "the container runs as root"
pass "container runs as uid $user_id"

compose exec -T annex node --input-type=module -e 'const { loadAdapter } = await import("/opt/annex/packages/core/dist/adapters.js"); for (const kind of ["anthropic", "google", "bedrock", "foundry"]) await loadAdapter(kind);' || fail "a provider adapter does not load"
pass "the provider adapters load"

compose exec -T annex node --input-type=module -e 'const { createRequire } = await import("node:module"); const require = createRequire("/opt/annex/packages/core/dist/main.js"); for (const name of ["registry", "router", "agents"]) await import(require.resolve(`@agent-platform/${name}`));' || fail "a library package does not load"
pass "the library packages load"

compose restart annex >/dev/null
wait_for_health "after a restart"
[ "$(read_token)" = "$token" ] || fail "the owner token changed after a restart"
pass "owner token survives a restart"

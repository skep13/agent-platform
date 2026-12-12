#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."

IMAGE=annex-core:check
CONTAINER=annex-check
VOLUME=annex-check-data
PORT=${ANNEX_CHECK_PORT:-14400}
BASE="http://127.0.0.1:$PORT"
HEALTH_WAIT_SECONDS=60

fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "ok: $*"; }
status_of() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

cleanup() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  docker volume rm "$VOLUME" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup

docker build -q -t "$IMAGE" . >/dev/null
pass "image builds"

docker run -d --name "$CONTAINER" \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  -v "$VOLUME:/var/lib/annex" -p "127.0.0.1:$PORT:4400" "$IMAGE" >/dev/null

waited=0
until [ "$(status_of "$BASE/api/health")" = 200 ]; do
  waited=$((waited + 1))
  [ "$waited" -le "$HEALTH_WAIT_SECONDS" ] || { docker logs "$CONTAINER" >&2; fail "/api/health did not answer 200 in ${HEALTH_WAIT_SECONDS}s"; }
  sleep 1
done
pass "/api/health answers 200"

[ "$(status_of "$BASE/api/tasks")" = 401 ] || fail "/api/tasks without a token did not answer 401"
pass "/api/tasks without a token answers 401"

token=$(docker exec "$CONTAINER" cat /var/lib/annex/data/owner-token)
[ -n "$token" ] || fail "no owner token in the volume"
[ "$(status_of -H "Authorization: Bearer $token" "$BASE/api/tasks")" = 200 ] || fail "/api/tasks with the owner token did not answer 200"
pass "/api/tasks with the owner token answers 200"

[ "$(docker exec "$CONTAINER" id -u)" != 0 ] || fail "the container runs as root"
pass "container runs as uid $(docker exec "$CONTAINER" id -u)"

docker restart "$CONTAINER" >/dev/null
waited=0
until [ "$(status_of "$BASE/api/health")" = 200 ]; do
  waited=$((waited + 1))
  [ "$waited" -le "$HEALTH_WAIT_SECONDS" ] || fail "/api/health did not answer 200 after a restart"
  sleep 1
done
[ "$(docker exec "$CONTAINER" cat /var/lib/annex/data/owner-token)" = "$token" ] || fail "the owner token changed after a restart"
pass "owner token survives a restart"

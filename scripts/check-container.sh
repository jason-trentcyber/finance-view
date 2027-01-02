#!/usr/bin/env bash
# Milestone 2, checks 4 and 6: starts the demo image the way the cluster runs
# it and checks what the image is. Leaves it running as $NAME on 127.0.0.1:$PORT
# for the browser tests and the load test.
#
#   scripts/check-container.sh <image> <expected-version>
set -euo pipefail
image="$1"
version="$2"
NAME="${NAME:-fv-check}"
PORT="${PORT:-3300}"
fail() { echo "FAIL: $*" >&2; exit 1; }

echo "== image user and contents"
user="$(docker inspect --format '{{.Config.User}}' "$image")"
echo "configured user: $user"
[ -n "$user" ] && [ "${user%%:*}" != "0" ] && [ "${user%%:*}" != "root" ] || fail "the image runs as root"

# Nothing in the image may reach a model, a bank, or accept an upload.
# shellcheck disable=SC2016
found="$(docker run --rm --entrypoint sh "$image" -c '
  ls /app/node_modules /app/node_modules/@* 2>/dev/null | grep -Eix "openai|@anthropic-ai|anthropic|ollama|@google|generative-ai|@huggingface|langchain|@langchain|plaid|teller|mx-platform-node|multer|formidable|busboy|@aws-sdk" || true
  grep -rlE "api\.openai\.com|api\.anthropic\.com|openrouter\.ai|generativelanguage\.googleapis\.com|localhost:11434|plaid\.com|api\.teller\.io|simplefin" /app/.next/server 2>/dev/null || true
  command -v npm npx corepack 2>/dev/null || true
')"
[ -z "$found" ] || fail "the image contains: $found"
echo "no model SDK, bank aggregator, upload library, model or bank host, or npm in the image"

echo "== start, as the cluster runs it: non-root, read-only root, writable /tmp only, 512 MiB"
docker rm -f "$NAME" >/dev/null 2>&1 || true
start=$(date +%s%N)
docker run -d --name "$NAME" --read-only --tmpfs /tmp:size=64m --memory 512m --memory-swap 512m \
  --cap-drop ALL --security-opt no-new-privileges -p "127.0.0.1:${PORT}:3000" "$image" >/dev/null
ready=""
for _ in $(seq 1 200); do
  if body="$(curl -fsS "http://127.0.0.1:${PORT}/api/health" 2>/dev/null)"; then ready=1; break; fi
  sleep 0.1
done
elapsed_ms=$(( ($(date +%s%N) - start) / 1000000 ))
[ -n "$ready" ] || { docker logs "$NAME" >&2; fail "not healthy after 20 s"; }
echo "healthy after ${elapsed_ms} ms: $body"
[ "$elapsed_ms" -lt 20000 ] || fail "took ${elapsed_ms} ms to start; the limit is 20000"
echo "$body" | grep -q "\"version\":\"${version}\"" || fail "health reports a different version than ${version}"
echo "$body" | grep -q '"demo":true' || fail "the image is not in demo mode"
curl -fsS "http://127.0.0.1:${PORT}/api/live" >/dev/null || fail "liveness endpoint"

echo "== inside the running container"
uid="$(docker exec "$NAME" id -u)"
echo "uid: $uid"
[ "$uid" != "0" ] || fail "running as root"
if docker exec "$NAME" sh -c 'touch /app/probe' 2>/dev/null; then fail "/app is writable"; fi
if docker exec "$NAME" sh -c 'touch /probe' 2>/dev/null; then fail "/ is writable"; fi
echo "root filesystem is read-only"
echo "all container checks passed"

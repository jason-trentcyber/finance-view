#!/usr/bin/env bash
# Stop: before the session ends its turn, run lint, the type check and the whole unit suite.
# They run in the sandbox (lib.sh). Exit 2 sends the agent back to fix them. Browser tests stay in CI; they need a build and a browser.
set -uo pipefail
HOOK_INPUT=$(cat)
. "$(dirname "$0")/lib.sh"

# Nothing changed on this branch: nothing to check.
[ -z "$(changed_files)" ] && exit 0

# A fingerprint of the working tree, so an unchanged tree is not re-run after it passed.
state_dir="$(git rev-parse --git-dir)/claude-hooks"
mkdir -p "$state_dir"
fingerprint=$( { git rev-parse HEAD; git diff HEAD; git ls-files --others --exclude-standard -z | xargs -0 -r sha256sum 2>/dev/null; } | sha256sum | cut -d' ' -f1)
[ "$(cat "$state_dir/green" 2>/dev/null)" = "$fingerprint" ] && exit 0

# Sent back once already and nothing changed since: let the session end, and say so to the person.
if [ "$(hook_field stop_hook_active)" = "true" ] && [ "$(cat "$state_dir/red" 2>/dev/null)" = "$fingerprint" ]; then
  printf '{"systemMessage":"The full suite is still failing and the agent changed nothing after being sent back. Do not treat this work as done."}\n'
  exit 0
fi
need_node_modules
sandbox_setup

if ! out=$(sandboxed npm run --silent lint 2>&1); then
  echo "$fingerprint" > "$state_dir/red"
  send_back "Not done: lint or the type check fails (hook .claude/hooks/full-suite.sh, 'npm run lint'):" "$out"
fi
if ! out=$(sandboxed npm test --silent 2>&1); then
  echo "$fingerprint" > "$state_dir/red"
  send_back "Not done: the unit suite fails (hook .claude/hooks/full-suite.sh, 'npm test'):" "$out"
fi
echo "$fingerprint" > "$state_dir/green"
say_if_unsandboxed
exit 0

#!/usr/bin/env bash
# PostToolUse on Edit|Write|MultiEdit: lint the file that was just written.
# Exit 2 puts the lint errors in front of the agent straight after its edit.
set -uo pipefail
HOOK_INPUT=$(cat)
. "$(dirname "$0")/lib.sh"

file=$(hook_field tool_input.file_path)
case "$file" in *.ts | *.tsx | *.js | *.jsx | *.mjs | *.cjs) ;; *) exit 0 ;; esac
rel=$(realpath --relative-to=. "$file" 2>/dev/null) || exit 0
case "$rel" in ../* | node_modules/*) exit 0 ;; esac
[ -f "$rel" ] || exit 0
need_node_modules
sandbox_setup

out=$(sandboxed npx --no-install eslint --max-warnings=0 --no-warn-ignored "$rel" 2>&1) ||
  send_back "Lint failed on $rel. Fix it before moving on (hook .claude/hooks/lint-edited.sh):" "$out"
say_if_unsandboxed
exit 0

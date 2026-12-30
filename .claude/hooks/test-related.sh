#!/usr/bin/env bash
# TaskCompleted: before a task can be marked complete, run the unit tests that cover what changed.
# Exit 2 keeps the task open and gives the agent the failures.
set -uo pipefail
HOOK_INPUT=$(cat)
. "$(dirname "$0")/lib.sh"

mapfile -t files < <(changed_files | grep -E '\.(ts|tsx|js|jsx|mjs)$' | grep -v '^e2e/' | while read -r f; do [ -f "$f" ] && echo "$f"; done)
[ "${#files[@]}" -eq 0 ] && exit 0
need_node_modules
sandbox_setup

task=$(hook_field task_subject)
out=$(sandboxed npx --no-install vitest related --run --passWithNoTests "${files[@]}" 2>&1) ||
  send_back "Task \"$task\" is not complete: tests covering the changed files fail (hook .claude/hooks/test-related.sh):" "$out"
say_if_unsandboxed
exit 0

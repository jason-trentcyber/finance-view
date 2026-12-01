# Shared by the hooks in this directory. Sourced, not executed.
# Hooks run outside the sandbox, from the repository root, with the hook's JSON input on stdin.

cd "${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}" || exit 1

# Read one field of the hook input. Node is already required by the project, so no jq.
hook_field() {
  printf '%s' "$HOOK_INPUT" | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      let v; try { v = process.argv[1].split(".").reduce((o, k) => o?.[k], JSON.parse(s)); } catch {}
      process.stdout.write(v === undefined || v === null ? "" : String(v));
    });' "$1"
}

need_node_modules() {
  if [ ! -d node_modules ]; then
    echo "node_modules is missing, so this check cannot run. Run 'npm ci' first." >&2
    exit 2
  fi
}

# Files this branch changes: committed since it left main, staged, unstaged and untracked.
changed_files() {
  local base
  base=$(git merge-base HEAD origin/main 2>/dev/null || git rev-parse HEAD)
  {
    git diff --name-only --diff-filter=d "$base"
    git diff --name-only --diff-filter=d HEAD
    git ls-files --others --exclude-standard
  } | sort -u
}

# Exit 2 with the end of a failed command's output on stderr, which Claude Code feeds back to the agent.
send_back() {
  local title=$1 out=$2
  { echo "$title"; echo; printf '%s\n' "$out" | tail -n 80; } >&2
  exit 2
}

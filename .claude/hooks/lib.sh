# Shared by the hooks in this directory. Sourced, not executed.
# Hooks run from the repository root, with the hook's JSON input on stdin. Claude Code does not sandbox a hook,
# so anything a hook runs that the agent may have written goes through `sandboxed` below.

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
  { unsandboxed_notice; echo "$title"; echo; printf '%s\n' "$out" | tail -n 80; } >&2
  exit 2
}

# Why the sandbox is not in use. Empty once sandbox_setup has found one that works.
SANDBOX_NOTE="sandbox_setup was not called"
SANDBOX_ARGS=()

# Works out, once per hook, how to run a command the way the session's own sandbox would: no network, none of
# the paths in sandbox.filesystem.denyRead of .claude/settings.json, and nothing writable but the repository
# and a temporary directory. Call it in the hook's own shell, not inside $( ).
sandbox_setup() {
  SANDBOX_ARGS=()
  if [ "$(uname -s)" != "Linux" ]; then
    SANDBOX_NOTE="these hooks can only sandbox on Linux, with bubblewrap"
    return
  fi
  if ! command -v bwrap > /dev/null 2>&1; then
    SANDBOX_NOTE="bubblewrap (bwrap) is not installed"
    return
  fi
  # A denied path that exists is covered by an empty directory or an empty file. The repository is bound
  # after them, so a checkout kept under a denied directory can still be read, and a denied path inside the
  # repository is covered after that, so the repository does not put it back.
  mapfile -d '' -t SANDBOX_ARGS < <(node -e '
    const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
    const repo = fs.realpathSync(process.cwd());
    const deny = JSON.parse(fs.readFileSync(".claude/settings.json", "utf8")).sandbox.filesystem.denyRead;
    if (!Array.isArray(deny) || deny.length === 0) throw new Error("no denyRead list");
    const args = ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"];
    const denied = [];
    for (const entry of deny) {
      const full = entry === "~" || entry.startsWith("~/") ? path.join(os.homedir(), entry.slice(1)) : path.resolve(entry);
      try { denied.push(fs.realpathSync(full)); } catch {}
    }
    const cover = (real) => (fs.statSync(real).isDirectory() ? args.push("--tmpfs", real) : args.push("--ro-bind", "/dev/null", real));
    const inRepo = (real) => real.startsWith(repo + path.sep);
    denied.filter((d) => !inRepo(d)).forEach(cover);
    // The one exception: a Node installed below a denied directory. Its own directory is put back, read-only,
    // or no check could run at all. Never a denied directory itself.
    const runtime = path.dirname(path.dirname(fs.realpathSync(process.execPath)));
    if (denied.some((d) => runtime.startsWith(d + path.sep))) args.push("--ro-bind", runtime, runtime);
    args.push("--bind", repo, repo);
    denied.filter(inRepo).forEach(cover);
    args.push("--chdir", repo, "--setenv", "TMPDIR", "/tmp");
    args.push("--unshare-net", "--unshare-pid", "--die-with-parent", "--");
    process.stdout.write(args.join("\0") + "\0");' 2> /dev/null)
  if [ "${#SANDBOX_ARGS[@]}" -eq 0 ]; then
    SANDBOX_NOTE="the denied paths could not be read from .claude/settings.json"
    return
  fi
  if ! bwrap "${SANDBOX_ARGS[@]}" node -e "" > /dev/null 2>&1; then
    SANDBOX_ARGS=()
    SANDBOX_NOTE="bubblewrap is installed but could not start Node in a sandbox on this machine"
    return
  fi
  SANDBOX_NOTE=""
}

# Run a command in the sandbox, or as it is when there is none. The hook says which (unsandboxed_notice).
sandboxed() {
  if [ -n "$SANDBOX_NOTE" ]; then "$@"; else bwrap "${SANDBOX_ARGS[@]}" "$@"; fi
}

unsandboxed_notice() {
  [ -n "$SANDBOX_NOTE" ] && echo "This hook ran its commands OUTSIDE the sandbox: $SANDBOX_NOTE."
}

# On a hook that passed: tell the person, once a session, that it ran outside the sandbox.
say_if_unsandboxed() {
  [ -z "$SANDBOX_NOTE" ] && return 0
  local dir session
  dir="$(git rev-parse --git-dir)/claude-hooks"
  session=$(hook_field session_id)
  [ -n "$session" ] && [ "$(cat "$dir/unsandboxed-said" 2> /dev/null)" = "$session" ] && return 0
  mkdir -p "$dir" && echo "$session" > "$dir/unsandboxed-said"
  printf '{"systemMessage":"%s"}\n' "$(unsandboxed_notice)"
}

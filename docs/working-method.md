# Working method

How work gets done in this repository. It follows Lydia Hallie's talk "Rethinking Claude Code best practices" (AI Engineer Code, 2026, <https://youtu.be/vlfCjWuv4es>). Where an older habit conflicts with the talk, the talk wins.

## The idea

A person used to steer each session, approve each command and read each change. Each of those jobs now belongs to the model, the harness or the environment. The person starts the work and reviews what comes out.

That is looser about approvals and stricter about what an agent can reach. The rule for which is which: if the agent gets it wrong once, can it be taken back? Wrong code can be reverted, so the model is trusted with it. A secret read into a transcript, discarded uncommitted work and a forced push cannot, so those are blocked in the harness.

## Practices

| Practice | How it applies here |
|---|---|
| The instruction file holds only what the code cannot show, in plain language without emphasis | `CLAUDE.md` is short. It has no stack description, command list or directory map. It is audited after each model upgrade. |
| Auto mode is the default; sessions are not approved command by command | Sessions run in auto mode. See "Per-developer setup" for why the repository cannot turn it on for you. |
| A guarantee exists only in the harness | Deny rules for secret reads and irreversible actions are committed in `.claude/settings.json`, so they travel with the repository into every session. |
| Sandbox shell commands, because an approved test run executes code nobody reviewed | The sandbox is enabled in `.claude/settings.json` with the credential paths denied. It covers shell commands and what they start. The agent's own file tools run outside it, which is why the deny rules exist as well. Hooks run outside it too, so the hooks here start their commands in a sandbox of their own (`.claude/hooks/lib.sh`). |
| Prefer a session on a fresh machine with no local secrets | Coding sessions run as cloud sessions: a fresh checkout, limited network, no real data anywhere on the machine. Keys a session needs are added to the environment as secrets that never reach the model. |
| Verification points instead of reading the whole change | Each issue says what done looks like as a check a plausible wrong result would fail. Work is split into tasks with their own tests. The session reports the actual output. |
| Checks that have to run are hooks | Lint after an edit, the touched tests when a task completes, the full suite before the session ends. A failing hook exits with status 2; with status 1 the task would be marked complete anyway. |
| Hand over something much bigger than usual and see where it gets stuck | Milestones are handed over whole. Where a session stalls or needs a person is the next thing to fix in the harness. |
| CI is the common gate | Every session ends in a pull request and CI runs the same checks on all of them. CI failures go back to the agent to fix, not through the maintainer. |
| A fresh-context review of every pull request, with separate agents checking each bug it reports | The review agent in `AI-GOVERNANCE.md`. A blocking finding is verified by a second pass before it blocks. |
| Human review scales with risk | The three merge tiers in `AI-GOVERNANCE.md`. |
| One coordinating session starts, tracks and verifies the others, and writes no code | The maintainer talks to one coordinating session. It splits a milestone into threads, checks what comes back against the definition of done, and sends incomplete work back. It runs on the strongest judgment model available; the threads run on a strong coding model. |

## What the talk does not cover and this repository keeps

Settling scope by structured questioning before any code, architecture decision records and the rule that a decided one is superseded and never edited, provenance labels and the `Model:` line, the eval gate, the ops loop, and the who-may-do-what table.

## State of the tooling

Checked against Claude Code 2.1.326 and its documentation on 2026-11-30.

| Feature | State |
|---|---|
| Deny rules in project settings | Work. A file read and a shell read of a denied path were both refused in this repository. |
| Auto mode | Available. `permissions.defaultMode: "auto"` takes effect only from user or managed settings, not from a repository's settings file. |
| Trusted repositories, domains and services for auto mode | Set in `autoMode.environment`, in plain language. The classifier reads it from user settings only, so that a checked-in file cannot grant itself trust. |
| Sandbox on Linux | Needs `bubblewrap` and `socat`. When one is missing, commands run unsandboxed with a warning unless `sandbox.failIfUnavailable` is set. On Ubuntu with the restriction on unprivileged user namespaces turned on, both can be installed and every sandboxed command still fails, because the stock AppArmor profile confines what runs inside `bwrap` and blocks the sandbox's Unix-socket filter. The fix is below. Turning the filter off with `allowAllUnixSockets` also makes commands run, but leaves the Docker socket reachable from inside the sandbox, so it is not used here. |
| Cloud sessions | Available on paid individual plans. Network access is limited by default; other hosts are added per environment. |
| A coordinating session over parallel threads | The Projects feature is in public beta and rolling out gradually. It is not available on the maintainer's account as of 2026-11-30. Until it is, one large cloud session per milestone is the way of working. |
| CI auto-fix and merge-when-ready | Documented. Not yet tried here. |

## Per-developer setup

Two settings cannot come from this repository, by design of the tool, so each developer sets them once in `~/.claude/settings.json`:

```json
{
  "permissions": { "defaultMode": "auto" },
  "autoMode": {
    "environment": [
      "$defaults",
      "Source control: github.com/jason-trentcyber/finance-view"
    ]
  }
}
```

On Linux, install the sandbox dependencies before the first local session: `sudo apt-get install bubblewrap socat`. Run `/sandbox` in a session to confirm nothing is missing.

On Ubuntu, if sandboxed commands fail with `apply-seccomp: write /proc/self/setgroups ... Permission denied`, the stock profile `/etc/apparmor.d/bwrap-userns-restrict` is the cause. It is also named `bwrap`, so it has to be unloaded and moved out before the profile from the Claude Code sandboxing documentation is installed as `/etc/apparmor.d/bwrap`:

```
sudo apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict
sudo mv /etc/apparmor.d/bwrap-userns-restrict /etc/bwrap-userns-restrict.bak
# write the documented profile to /etc/apparmor.d/bwrap, then:
sudo apparmor_parser -r /etc/apparmor.d/bwrap
```

This lets any program on the machine create user namespaces through `bwrap`, which Ubuntu otherwise restricts. Afterwards, check that a sandboxed command cannot write outside the repository, read `~/.ssh`, reach an unlisted host or open the Docker socket.

## Writing an issue

- State the outcome and what done looks like as checks that pass or fail.
- Name the likely wrong result and the check that catches it. For example: "transfers between own accounts are excluded from spending; a fixture with a card payment and its matching bank debit yields spending equal to the card purchases only."
- Do not prescribe files or steps the agent can work out from the code.
- Ask for the actual output of the checks in the pull request.

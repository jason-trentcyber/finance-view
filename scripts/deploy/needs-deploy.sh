#!/usr/bin/env bash
# Decides whether commit $1 changes what the demo serves, compared with the
# version the demo reports at $2 (its /api/health URL). Prints "deploy=true" or
# "deploy=false" and a reason, for $GITHUB_OUTPUT.
#
# Deploys unless every file changed since the deployed commit is documentation.
# Comparing with what is deployed, not with the previous commit, means a
# docs-only merge after a failed deploy still ships the code before it.
set -euo pipefail
sha="$1"
health_url="$2"

decide() { echo "deploy=$1"; echo "reason=$2"; exit 0; }

deployed="$(curl -fsS --max-time 10 "$health_url" 2>/dev/null | sed -n 's/.*"version":"\([0-9a-f]\{40\}\)".*/\1/p' || true)"
[ -n "$deployed" ] || decide true "the demo reports no deployed commit"
git cat-file -e "${deployed}^{commit}" 2>/dev/null || decide true "the deployed commit ${deployed} is not in this history"
[ "$deployed" != "$sha" ] || decide false "${sha} is already deployed"
if git merge-base --is-ancestor "$sha" "$deployed"; then decide false "a later commit (${deployed}) is already deployed"; fi

# Paths that never reach the image or the cluster.
docs='^(docs/|.*\.md$|LICENSE$|\.github/pull_request_template\.md$|\.github/rulesets/)'
code="$(git diff --name-only "$deployed" "$sha" | grep -Ev "$docs" || true)"
[ -n "$code" ] || decide false "only documentation changed since ${deployed}"
decide true "$(echo "$code" | wc -l | tr -d ' ') non-documentation files changed since ${deployed}"

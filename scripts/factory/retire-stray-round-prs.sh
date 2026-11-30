#!/usr/bin/env bash
# Close the pull requests the agent action opens for itself, once their work has
# been pushed where it belongs.
#
# On `schedule` / `workflow_dispatch` the action pushes `opencode/<kind>-<hex>-<ts>`
# and opens a PR against main from it. The factory's own push job delivers the
# same commits to `factory/<n>-work`; the stray PR is then a second, unreviewed
# Change for the same work and eats a slot of the open-Change cap.
#
# Closed only when ALL of these hold, so no work is ever dropped:
#   * the head branch is `opencode/dispatch-*` or `opencode/schedule-*`;
#   * the PR was opened by the factory App;
#   * its head commit is reachable from the branch that was just pushed.
# Anything else — a human's `opencode/*` branch, an older round's stray whose
# commits are not on this branch — is left untouched.
#
# Usage: retire-stray-round-prs.sh <factory/branch>
# Needs: GITHUB_REPOSITORY, a token with pull-requests:write and contents:write.
set -euo pipefail

branch="${1:-}"
case "$branch" in
  factory/?*) ;;
  *)
    echo "retire-stray-round-prs: refusing '$branch' — not a factory/* branch" >&2
    exit 1
    ;;
esac

repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
# `gh` prints the App as `app/<slug>`; the REST API as `<slug>[bot]`.
app_logins='["app/convocarados-factory","convocarados-factory[bot]"]'

strays="$(gh pr list --repo "$repo" --state open --limit 100 \
  --json number,headRefName,headRefOid,author \
  --jq "[.[] | select(.headRefName | test(\"^opencode/(dispatch|schedule)-\"))
                | select(.author.login as \$a | ${app_logins} | index(\$a))]")"

[ "$(printf '%s' "$strays" | jq 'length')" != "0" ] || {
  echo "retire-stray-round-prs: no stray round PRs"
  exit 0
}

printf '%s' "$strays" | jq -c '.[]' | while read -r pr; do
  number="$(printf '%s' "$pr" | jq -r .number)"
  stray="$(printf '%s' "$pr" | jq -r .headRefName)"
  oid="$(printf '%s' "$pr" | jq -r .headRefOid)"

  # The stray's commits must be here to be compared; fetch the exact ref.
  git fetch --quiet origin "refs/heads/$stray:refs/remotes/origin/$stray" 2>/dev/null || true
  if ! git cat-file -e "$oid^{commit}" 2>/dev/null; then
    echo "retire-stray-round-prs: #$number ($stray) — commit $oid not available; left open"
    continue
  fi
  if ! git merge-base --is-ancestor "$oid" "refs/heads/$branch"; then
    echo "retire-stray-round-prs: #$number ($stray) carries work that is not on $branch; left open"
    continue
  fi

  gh pr close "$number" --repo "$repo" --delete-branch \
    --comment "factory: the agent action opened this for its own branch. Its commits are on \`$branch\`, which is where the round was delivered, so this one is closed." \
    || echo "::warning title=Stray round PR::could not close #$number ($stray)"
  echo "retire-stray-round-prs: closed #$number and deleted $stray"
done

#!/usr/bin/env bash
# Put a round's work back on the Change's own branch.
#
# The agent action never commits on the branch it was started on. On
# `schedule` and `workflow_dispatch` it runs `git checkout -b opencode/<kind>-…`
# first, the agent commits there, and the action then pushes that new branch and
# opens its own pull request. The workflow's packaging step bundles
# `refs/heads/factory/<n>-work`, which never moved — so the bundle is empty
# ("Refusing to create empty bundle"), the push job posts "Round complete"
# without pushing, and the work sits on a stray `opencode/*` branch.
#
# This moves `refs/heads/<branch>` to HEAD, and only when that is a
# fast-forward. A branch that is not an ancestor of HEAD is never moved: that
# would drop commits somebody pushed, which is worse than a lost round.
#
# Usage: sync-round-branch.sh <factory/branch>
# Exit:  0 whether or not it moved (the caller reads the log); 1 on misuse.
set -euo pipefail

branch="${1:-}"
case "$branch" in
  factory/?*) ;;
  *)
    echo "sync-round-branch: refusing '$branch' — only factory/* branches are ever moved" >&2
    exit 1
    ;;
esac

head="$(git rev-parse --verify --quiet HEAD)" || {
  echo "sync-round-branch: no HEAD to sync from" >&2
  exit 1
}

local_ref="refs/heads/$branch"
remote_ref="refs/remotes/origin/$branch"

if ! git rev-parse --verify --quiet "$local_ref" >/dev/null; then
  echo "sync-round-branch: $branch does not exist locally; nothing to move"
  exit 0
fi

if [ "$(git rev-parse "$local_ref")" = "$head" ]; then
  echo "sync-round-branch: $branch is already at HEAD"
  exit 0
fi

# Both tips must be ancestors of HEAD. The local branch alone is not enough: a
# local branch that was reset behind the remote would let HEAD "fast-forward"
# it while still dropping what the remote has.
if ! git merge-base --is-ancestor "$local_ref" "$head"; then
  echo "sync-round-branch: HEAD does not descend from $branch; left alone" >&2
  exit 0
fi
if git rev-parse --verify --quiet "$remote_ref" >/dev/null &&
  ! git merge-base --is-ancestor "$remote_ref" "$head"; then
  echo "sync-round-branch: HEAD does not descend from origin/$branch; left alone" >&2
  exit 0
fi

# `update-ref`, not `branch -f`: the branch may be the one checked out, which
# `branch -f` refuses. The old value is passed so a concurrent move loses.
git update-ref -m "factory: fast-forward $branch to the round's HEAD" \
  "$local_ref" "$head" "$(git rev-parse "$local_ref")"
echo "sync-round-branch: moved $branch to $(git rev-parse --short "$head")"

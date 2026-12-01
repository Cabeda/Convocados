#!/usr/bin/env bash
# The heartbeat's one job: start the roles that have work, as workflow_dispatch.
#
# GitHub fires this repository's crons about three times a day, so the janitor
# also runs on events that mean "something just changed" (a CI run finished, an
# Issue was queued, a Change closed) and calls this. It must therefore be safe
# to run twenty times an hour:
#
#   * it only DISPATCHES — it edits, comments on and labels nothing;
#   * it dispatches only the four workflows listed below, never itself;
#   * it skips a workflow that already has a run waiting to start, so a burst of
#     events leaves at most one queued run per workflow (one per lane for the Fixer);
#   * the dispatched workflow picks its own work and exits when there is none.
#
# Why `workflow_dispatch` and not `repository_dispatch`: the agent action
# supports six events and `repository_dispatch` is not one of them. A run it
# started claimed an Issue, then died in the agent step ("Unsupported event
# type") and was delivered as Blocked.
#
# Needs: GH_TOKEN with actions:write and issues:read, GITHUB_REPOSITORY.
# Env:   FACTORY_PAUSED (stop everything), FACTORY_REF (default: main),
#        FACTORY_LANES (default: 3).
set -euo pipefail

repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
ref="${FACTORY_REF:-main}"
lanes="${FACTORY_LANES:-3}"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"

if [ "${FACTORY_PAUSED:-}" = "true" ]; then
  echo "FACTORY_PAUSED=true — the factory is stopped. Nothing dispatched." >&2
  exit 0
fi

# Runs that exist but have not started: a dispatch now would only queue behind them.
waiting() {
  gh run list --repo "$repo" --workflow "$1" --limit 30 --json status \
    --jq '[.[] | select(.status == "queued" or .status == "pending" or .status == "waiting" or .status == "requested")] | length'
}

# dispatch <workflow-file> <max-waiting> [gh workflow run -f ...]
dispatch() {
  local file="$1" cap="$2"
  shift 2
  local queued
  queued="$(waiting "$file")"
  if [ "$queued" -ge "$cap" ]; then
    echo "- \`$file\`: $queued run(s) already waiting — skipped" | tee -a "$summary"
    return 0
  fi
  gh workflow run "$file" --repo "$repo" --ref "$ref" "$@"
  echo "- \`$file\`${*:+ ($*)}: dispatched" | tee -a "$summary"
}

echo "### Heartbeat" >> "$summary"

# Ready Issues: the label is the offer, but a queue must keep moving after a
# Change closes and the runners are free. Pick the OLDEST ready Issue that does
# not already have a Change — the label is never removed, so the globally oldest
# labelled Issue is usually the one already in flight, and offering it forever
# would starve every younger Issue. Admission applies the same exclusion; the
# dispatcher must offer the same candidate set or the two disagree.
# Sort locally because `gh issue list` returns newest first, and FIFO is what
# stops an old Issue starving behind a busy week.
claimed_branches="$(gh pr list --repo "$repo" --state open --limit 100 --json headRefName \
  --jq '.[].headRefName' 2>/dev/null || true)"
ready_issue=""
while IFS= read -r number; do
  [ -n "$number" ] || continue
  if [ -n "$claimed_branches" ] && printf '%s\n' "$claimed_branches" | grep -q "^factory/$number-"; then
    continue
  fi
  ready_issue="$number"
  break
done < <(gh issue list --repo "$repo" --state open --label ready-for-agent --limit 100 \
  --json number,createdAt --jq 'sort_by(.createdAt) | .[].number')
if [ -n "$ready_issue" ]; then
  dispatch factory-issue.yml 1 -f issue="$ready_issue"
else
  echo "- \`factory-issue.yml\`: no ready Issue — skipped" | tee -a "$summary"
fi

# The Fixer: only when an Explorer has queued something.
queued_issues="$(gh issue list --repo "$repo" --state open --label factory:explored \
  --limit 1 --json number --jq length)"
if [ "$queued_issues" != "0" ]; then
  for lane in $(seq 0 $((lanes - 1))); do
    dispatch factory-fix.yml "$lanes" -f lane="$lane"
  done
else
  echo "- \`factory-fix.yml\`: the queue is empty — skipped" | tee -a "$summary"
fi

# One of each, serialised, because their concurrency groups hold one pending run:
# a second dispatch would replace the first, not double the throughput.
dispatch factory-reviewer.yml 1
dispatch factory-fix-loop.yml 1
# `dry-run` defaults to true on a dispatch; a heartbeat that never merged anything
# would be a heartbeat in name only. The merge gate itself decides what lands.
dispatch factory-merge.yml 1 -f dry-run=false

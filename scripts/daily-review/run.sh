#!/usr/bin/env bash
# Daily senior review dispatcher: the review runs in factory-daily.yml, so a
# local run consumes the workflow's pinned runtime, lenses, policy preflight,
# trusted publisher and completion contract. This script only locks, logs and
# dispatches; it never selects a global `opencode` or publishes an Issue.
#
# Manual: scripts/daily-review/run.sh · Dry: --dry-run · Status: --status
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/convocados/daily-review"
DATE="${DAILY_REVIEW_DATE:-$(date -u +%F)}"
WORKFLOW="factory-daily.yml"
LOG="$STATE_DIR/$DATE.log"
LOCK="$STATE_DIR/run.lock"
PREFLIGHT="$STATE_DIR/preflight.txt"
mkdir -p "$STATE_DIR"

DRY_RUN=false; STATUS_ONLY=false
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=true ;;
    --status) STATUS_ONLY=true ;;
    *) echo "daily review: unknown argument: $arg" >&2; exit 2 ;;
  esac
done
for cmd in gh flock; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "daily review: missing required command: $cmd" >&2; exit 3; }
done

cd "$REPO_ROOT"
REPO="${DAILY_REVIEW_REPO:-${GITHUB_REPOSITORY:-}}"
REPO_ARGS=(); if [[ -n "$REPO" ]]; then REPO_ARGS=(--repo "$REPO"); fi
REF="${DAILY_REVIEW_REF:-}"; GH_AUTH=false
if gh auth status >/dev/null 2>&1; then GH_AUTH=true; fi
if [[ -z "$REF" && "$GH_AUTH" == true ]]; then
  REF="$(gh repo view "${REPO_ARGS[@]}" --json defaultBranchRef --jq .defaultBranchRef.name 2>/dev/null || true)"
fi
REF="${REF:-main}"

if [[ "$STATUS_ONLY" == true ]]; then
  echo "daily review status ($DATE): repo=${REPO:-<from git remote>} ref=$REF"
  command -v systemctl >/dev/null 2>&1 \
    && systemctl --user list-timers convocados-daily-review.timer --no-pager 2>/dev/null | sed 's/^/  timer: /' \
    || echo "  timer: not installed (or no user systemd session)"
  gh run list --workflow "$WORKFLOW" --created ">=$DATE" --limit 10 "${REPO_ARGS[@]}" | sed 's/^/  run: /'
  exit 0
fi

# One run at a time. A second timer tick (or a manual run) exits quietly.
exec 9>"$LOCK"
if ! flock -n 9; then echo "daily review already running; exiting" >&2; exit 0; fi

{
  echo "date=$DATE"; echo "repo=${REPO:-<from git remote>}"; echo "ref=$REF"; echo "workflow=$WORKFLOW"
  if [[ "$GH_AUTH" == true ]]; then echo "gh_auth=ok"; else echo "gh_auth=FAILED"; fi
} >"$PREFLIGHT" 2>&1

# A dry run may preview without authentication; a real dispatch cannot.
if [[ "$DRY_RUN" != true && "$GH_AUTH" != true ]]; then
  echo "daily review: gh is not authenticated; run 'gh auth login'" >&2; exit 3
fi

# Active or already-successful runs today are the duplicate; a failed run may be
# retried, and the publisher deduplicates fingerprints either way.
duplicate=false
if [[ "$GH_AUTH" == true ]]; then
  duplicate="$(gh run list --workflow "$WORKFLOW" --created ">=$DATE" --limit 20 "${REPO_ARGS[@]}" \
    --json status,conclusion,createdAt \
    --jq '[.[] | select((.createdAt | startswith("'"$DATE"'")) and (.status != "completed" or .conclusion == "success"))] | length > 0')"
fi
if [[ "$duplicate" == true ]]; then
  echo "status=skipped reason=already-dispatched-today workflow=$WORKFLOW date=$DATE" >"$LOG"
  echo "daily review: a run already exists for $DATE; see $LOG"; exit 0
fi
if [[ "$DRY_RUN" == true ]]; then
  echo "status=would-dispatch command=gh workflow run $WORKFLOW --ref $REF ${REPO_ARGS[*]-}" >"$LOG"
  echo "daily review dry run: gh workflow run $WORKFLOW --ref $REF ${REPO_ARGS[*]-}"; exit 0
fi

set +e
output="$(gh workflow run "$WORKFLOW" --ref "$REF" "${REPO_ARGS[@]}" 2>&1)"; STATUS=$?
set -e
echo "$output" >>"$LOG"
RUN_ID="$(sed -n 's#.*/actions/runs/\([0-9][0-9]*\).*#\1#p' <<<"$output" | head -n 1)"
if [[ $STATUS -eq 0 && -z "$RUN_ID" ]]; then
  RUN_ID="$(gh run list --workflow "$WORKFLOW" --created ">=$DATE" --limit 1 "${REPO_ARGS[@]}" \
    --json databaseId --jq '.[0].databaseId // empty' 2>/dev/null || true)"
  [[ -n "$RUN_ID" ]] || { echo "dispatched, but could not resolve the run id" >>"$LOG"; STATUS=1; }
fi
if [[ $STATUS -eq 0 ]]; then
  set +e; gh run watch "$RUN_ID" --exit-status --compact "${REPO_ARGS[@]}" >>"$LOG" 2>&1; STATUS=$?; set -e
fi
if [[ $STATUS -ne 0 ]]; then
  {
    echo "date=$DATE"; echo "status=failed"; echo "exit=$STATUS"; echo "finished=$(date -Is)"
    echo "--- tail ---"; tail -40 "$LOG" 2>/dev/null || true
  } >"$STATE_DIR/last-failure.txt"
  echo "daily review failed (exit $STATUS); see $LOG" >&2; exit "$STATUS"
fi

rm -f "$STATE_DIR/last-failure.txt"
{ echo "date=$DATE"; echo "status=ok"; echo "finished=$(date -Is)"; } >"$STATE_DIR/last-run.txt"
find "$STATE_DIR" -maxdepth 1 -name '*.log' -mtime +30 -delete 2>/dev/null || true
echo "daily review dispatched: run $RUN_ID; see $LOG"

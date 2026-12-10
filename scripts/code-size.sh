#!/usr/bin/env bash
# Maintainable lines of code, by bucket.
#
# The goal this measures ("halve the codebase") is only checkable if the number
# is reproducible and cannot be moved by changing what is counted. So the
# exclusions are fixed here, in one place, and are only generated output,
# vendored data, or prose:
#
#   - lockfiles and binary assets (not code): archives (`*.jar`) by extension,
#     and any file with no text content by detection — a zip's `0x0A` bytes are
#     not lines anyone wrote
#   - Markdown (prose, not code)
#   - `generated/` trees, `.astro/` output and `*-prof.txt`: the device-measured
#     Android baseline profiles are a build artifact committed so the release
#     APK keeps its cold-start optimisation; nobody hand-writes those lines
#
# Everything else counts, including migrations and tests. Deleting a test to
# move this number is gaming the metric (AGENTS.md: "Never cheat a gate");
# deleting a test another one subsumes is not, and coverage must hold.
#
# Usage: scripts/code-size.sh [--json]
set -euo pipefail
cd "$(dirname "$0")/.."

code_files() {
  git ls-files \
    | grep -vE '\.(md|markdown|png|jpe?g|webp|gif|ico|svg|ttf|otf|woff2?|lock|bru|jar)$' \
    | grep -vE '(^|/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$' \
    | grep -v '/generated/' \
    | grep -vE '(^|/)(baseline|startup)-prof\.txt$' \
    | grep -vE '(^|/)\.astro/' \
    | while IFS= read -r f; do grep -Iq . "$f" 2>/dev/null && echo "$f"; done
}

# stdin: newline-separated paths -> line count
lines() {
  grep -v '^$' | tr '\n' '\0' | xargs -0 cat 2>/dev/null | wc -l | tr -d ' '
}

all=$(code_files)
total=$(printf '%s\n' "$all" | lines)

web_source=$(printf '%s\n' "$all" | grep '^src/' | grep -v '^src/test/' | lines)
web_tests=$(printf '%s\n' "$all" | grep '^src/test/' | lines)

android_all=$(printf '%s\n' "$all" | grep '^android-app/')
android_tests=$(printf '%s\n' "$android_all" | grep -E '/src/(test|androidTest)/' | lines)
android_source=$(printf '%s\n' "$android_all" | grep -vE '/src/(test|androidTest)/' | lines)

schema=$(printf '%s\n' "$all" | grep '^prisma/schema\.prisma$' | lines)
migrations=$(printf '%s\n' "$all" | grep '^prisma/migrations/' | lines)
scripts_loc=$(printf '%s\n' "$all" | grep '^scripts/' | lines)

bucketed=$((web_source + web_tests + android_source + android_tests + schema + migrations + scripts_loc))
other=$((total - bucketed))

if [ "${1:-}" = "--json" ]; then
  printf '{"web_source":%d,"web_tests":%d,"android_source":%d,"android_tests":%d,"schema":%d,"migrations":%d,"scripts":%d,"other":%d,"total":%d}\n' \
    "$web_source" "$web_tests" "$android_source" "$android_tests" "$schema" "$migrations" "$scripts_loc" "$other" "$total"
  exit 0
fi

printf '%-22s %8s\n' bucket lines
printf '%-22s %8s\n' web-source "$web_source"
printf '%-22s %8s\n' web-tests "$web_tests"
printf '%-22s %8s\n' android-source "$android_source"
printf '%-22s %8s\n' android-tests "$android_tests"
printf '%-22s %8s\n' prisma-schema "$schema"
printf '%-22s %8s\n' prisma-migrations "$migrations"
printf '%-22s %8s\n' scripts "$scripts_loc"
printf '%-22s %8s\n' other "$other"
printf '%-22s %8s\n' TOTAL "$total"

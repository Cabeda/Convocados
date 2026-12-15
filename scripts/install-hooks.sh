#!/bin/sh
set -e
# Install git hooks from scripts/ into the git hooks directory.
# Run this once after cloning: pnpm setup-hooks
# Uses --git-path hooks so it works in worktrees too (resolves to the shared
# hooks dir git actually reads from).

HOOKS_DIR="$(git rev-parse --git-path hooks)"
SCRIPTS_DIR="$(dirname "$0")"

# Materialize the Mordecai runtime first (pinned version, same ref the
# workflows' factory-runtime@v1.17.0 action uses): the hooks run factory
# scripts through the symlinks, which dangle until .factory-runtime exists.
# Presence is not version: .mordecai-ref records what was cloned, and a pin
# bump re-materializes instead of silently running the old runtime.
MORDECAI_REF=v1.17.0
current_ref=""
if [ -f .factory-runtime/.mordecai-ref ]; then
  current_ref=$(cat .factory-runtime/.mordecai-ref)
fi
if [ "$current_ref" != "$MORDECAI_REF" ]; then
  echo "▶ materializing Mordecai $MORDECAI_REF into .factory-runtime"
  rm -rf .factory-runtime
  git clone --depth 1 --branch "$MORDECAI_REF" https://github.com/Cabeda/mordecai .factory-runtime
  printf %s "$MORDECAI_REF" > .factory-runtime/.mordecai-ref
fi

echo "Installing git hooks..."

mkdir -p "$HOOKS_DIR"
cp "$SCRIPTS_DIR/pre-commit.sh" "$HOOKS_DIR/pre-commit"
chmod +x "$HOOKS_DIR/pre-commit"
cp "$SCRIPTS_DIR/pre-push.sh" "$HOOKS_DIR/pre-push"
chmod +x "$HOOKS_DIR/pre-push"

echo "✓ pre-commit hook installed (secret scan)."
echo "✓ pre-push hook installed."

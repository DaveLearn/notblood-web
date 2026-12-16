#!/usr/bin/env bash
# Commit build/site and push it to the gh-pages branch, which GitHub Pages
# serves. Run through `pixi run publish-site`, which builds it first.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SITE="$ROOT/build/site"
REPO="$(git -C "$ROOT" remote get-url origin)"
if [ ! -d "$SITE/.git" ]; then
  git -C "$SITE" init -q -b gh-pages
  git -C "$SITE" remote add origin "$REPO"
  # Continue the published branch if there is one, keeping the new files.
  if git -C "$SITE" fetch -q origin gh-pages 2>/dev/null; then git -C "$SITE" reset -q --mixed origin/gh-pages; fi
fi
# Publish under the same identity as this repo.
git -C "$SITE" config user.name "$(git -C "$ROOT" config user.name)"
git -C "$SITE" config user.email "$(git -C "$ROOT" config user.email)"
cd "$SITE"
git add -A
if git diff --cached --quiet; then echo "site unchanged"; else git commit -q -m "${1:-Build from $(git -C "$ROOT" rev-parse --short HEAD)}"; fi
# Also sends a commit that an earlier run could not
git push -u origin gh-pages

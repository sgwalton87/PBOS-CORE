#!/usr/bin/env bash
# Source validation only. No cloud credentials, rollout, reservation or mission.
set -euo pipefail

repo_root="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
cd "$repo_root"

for program in node npm python3 ruby; do
  if ! command -v "$program" >/dev/null 2>&1; then
    printf 'Missing test prerequisite: %s\n' "$program" >&2
    exit 2
  fi
done

if [ ! -x node_modules/.bin/vitest ] || [ ! -x node_modules/.bin/tsc ]; then
  printf '%s\n' 'Dependencies missing. Run npm ci --ignore-scripts, then retry.' >&2
  exit 2
fi

printf 'Validating MB-03 forward sources at checkout %s\n' "$(git rev-parse HEAD)"
npm run typecheck
./node_modules/.bin/vitest run \
  tests/mission-forward-*.test.ts \
  tests/terminal-successor-admission.test.ts \
  pbos/production-runtime/tests/hosted-playbook-codex-composition.test.ts \
  pbos/tools/tests/mb03-protected-playbook-codex.test.ts
python3 -B -m unittest discover -s containers/mb03-controller/tests
git diff --check

printf '%s\n' 'FORWARD_SOURCE_CHECKS_PASSED' \
  'Independent receipt acceptance, deployment approval and mission execution remain separate requirements.'

#!/usr/bin/env bash
# One fresh, credential-free Playbook build per invocation on a disposable Linux host.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
root=$(mktemp -d "${RUNNER_TEMP:-/tmp}/genesis.XXXXXXXX")
repo=https://github.com/sgwalton87/playbook-platform.git
revision=$(git ls-remote --exit-code "$repo" refs/heads/main | cut -f1)
[[ "$revision" =~ ^[0-9a-f]{40}$ ]]
core=$(git rev-parse HEAD)
coreRoot=$PWD
echo "Genesis $core / Playbook $revision"
node_modules/.bin/tsx pbos/tools/genesis-cloud-bootstrap.ts "$root/plan" "$revision" > "$root/plan.log"
node_modules/.bin/tsx pbos/tools/genesis-feature.ts "$root/plan"
cmp "$root/plan/feature.patch" docs/operations/genesis-proposals/sch-05.patch
echo "Generated scholarship patch matches published proposal byte for byte"
cd "$root/plan/repositories/sgwalton87--playbook-platform"
[[ "$(git rev-parse HEAD^)" == "$revision" ]]
mkdir "$root/home"
clean=(env -i PATH="$PATH" HOME="$root/home" CI=true NEXT_TELEMETRY_DISABLED=1)
"${clean[@]}" npm ci --ignore-scripts --no-audit --no-fund
"${clean[@]}" node scripts/pbos/patch-next-eslint-glob.mjs
"${clean[@]}" npm test -- tests/unit/academic/scholarship-check.test.tsx tests/unit/academic/scholarships.test.ts
"${clean[@]}" node "$coreRoot/scripts/genesis-check-scholarship.cjs"
"${clean[@]}" npm run build
# Next.js refreshes its generated route declarations during compilation.
git diff --quiet HEAD -- . ':(exclude)next-env.d.ts'
[[ "$(git ls-remote --exit-code "$repo" refs/heads/main | cut -f1)" == "$revision" ]]
"${clean[@]}" node - "$core" "$revision" "$root/plan" <<'NODE'
const fs = require('node:fs');
const crypto = require('node:crypto');
const [core, revision, plan] = process.argv.slice(2);
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const receipt = JSON.parse(fs.readFileSync(plan + '/receipt.json','utf8'));
const manifest = '.next/server/app-paths-manifest.json';
const paths = Object.keys(JSON.parse(fs.readFileSync(manifest,'utf8')));
const buildId = fs.readFileSync('.next/BUILD_ID','utf8').trim();
if (!buildId || !paths.length || receipt.revision !== revision ||
    receipt.stateSha256 !== hash(plan + '/genesis-state.json') || receipt.runs !== 0)
    throw Error('Build or Genesis state could not be verified');
console.log(JSON.stringify({core, revision, buildId, appEntries:paths.length,
    manifestSha256:hash(manifest), queueCount:receipt.count,
    type:'feature-proposal', feature:JSON.parse(fs.readFileSync(plan + '/feature.json','utf8')).patchSha256, deployed:false},null,2));
NODE

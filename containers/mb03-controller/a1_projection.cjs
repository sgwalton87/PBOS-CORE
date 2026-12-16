// Read-only bridge to the existing issuer. No secret values, signed package or RunJob operation.
const fs = require("node:fs");
const assert = require("node:assert/strict");
const {projectActivation} = require("../../scripts/mb03_review/a1/activation-projection.ts");
const {reviewBoundary} = require("../../scripts/mb03_review/a1/issuer.ts");
const {missionCustody} = require("../../scripts/mb03_review/a1/forward-package.ts");
const {expectedForwardClaim} = require("../../pbos/production-runtime/mission-forward-claim.ts");
const {readDecision, reviewer, a1GateText} = require("../../pbos/production-runtime/mission001-a1-decisions.ts");
const {evidenceDigest, evidenceJson} = require("../../pbos/master-builder/remote-attestation.ts");

async function verifiedProjection({job, nonce, release, gate}, request = fetch) {
    expectedForwardClaim(nonce);
    const projection = projectActivation(job, nonce);
    if (!gate) return projection;
    const {boundary, gateAComment} = gate;
    const hash = reviewBoundary(boundary, missionCustody);
    assert.equal(boundary.attempt, nonce);
    assert.equal(boundary.release.coreCommit, release);
    assert.equal(boundary.runtime.image, job.template.template.containers[0].image);
    assert.deepEqual(boundary.activationProjection, projection);
    await readDecision(gateAComment, 95, reviewer, a1GateText(nonce, hash),
        Date.now() + 15000, process.env.GH_TOKEN, request);
    return {...projection, boundarySha256: hash};
}

async function main() {
    const message = JSON.parse(fs.readFileSync(0, "utf8"));
    if (message.readback) {
        const template = message.readback.template;
        const hash = value => evidenceDigest(evidenceJson(value));
        return {armedTaskSha: hash(template.template), armedJobTemplateSha: hash(template)};
    }
    return verifiedProjection(message);
}
module.exports = {verifiedProjection};
if (require.main === module) main().then(result => process.stdout.write(JSON.stringify(result)))
    .catch(() => { process.exitCode = 1; });

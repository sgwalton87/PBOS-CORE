import { boundedJson, timeLeft } from "./a1-response";
import { evidenceDigest } from "../master-builder/remote-attestation";
import type { SignedForwardContinuationApproval } from "./hosted-signed-mission-approval";

// Shared with the private issuer. An engineering acceptance never matches
// either operational decision. Comment references are locators, never proof.
const repo = "sgwalton87/PBOS-CORE";
export const owner = 294628948;
export const reviewer = 359396399;
const positive = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;
function check(ok: unknown, reason: string): asserts ok {
    if (!ok) throw Error("A1_ISSUER_" + reason);
}
export const a1GateText = (attempt: string, sha: string) => `I accept Gate A for MB03-MISSION-001 attempt ${attempt} under Amendment A1 at containment boundary SHA-256 ${sha}. This verifies containment only.`;
export const a1ExecutiveText = (attempt: string, manifest: string, signature: string) =>
    `I authorize one staging dispatch of MB03-MISSION-001 attempt ${attempt} at signed manifest SHA-256 ${manifest}, custodian signature SHA-256 ${signature}. Zero retries.`;

type Decision = {id?:number;html_url?:string;issue_url?:string;user?:{id?:number;type?:string};body?:string;created_at?:string;updated_at?:string};
export async function readDecision(id: number, issue: number, actor: number, body: string, deadline: number,
    token: string, request: typeof fetch = fetch): Promise<number> {
    check(positive(id) && token && !/\s/.test(token), "DECISION_BINDING");
    const result = await request("https://api.github.com/repos/" + repo + "/issues/comments/" + id,{method:"GET",
        headers:{Authorization:"Bearer " + token,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28"},
        redirect:"error",cache:"no-store",signal:AbortSignal.timeout(timeLeft(deadline))});
    if (result.status !== 200) { await result.body?.cancel(); throw Error("A1_ISSUER_DECISION_UNAVAILABLE"); }
    const record = await boundedJson(result,32768) as Decision;
    const created = Date.parse(record?.created_at ?? "");
    check(record?.id === id && record.html_url === `https://github.com/${repo}/issues/${issue}#issuecomment-${id}` &&
        record.issue_url === `https://api.github.com/repos/${repo}/issues/${issue}` &&
        record.user?.id === actor && record.user.type === "User" && record.body === body &&
        Number.isFinite(created) && created <= Date.now() && record.created_at === record.updated_at, "DECISION");
    return created;
}

/** Called only after authenticating the exact forward envelope. Keep the
 * independent issuer and one-shot reservation checks separate from these reads.
 */
export function forwardDecisions(approval: SignedForwardContinuationApproval) {
    const {payload, signatureBase64, gateAComment, ownerComment} = approval;
    const {nonce, a1ManifestSha256, a1BoundarySha256} = payload;
    const signature = Buffer.from(signatureBase64, "base64");
    check(payload.schema === "pbos.hosted-forward-continuation.v1" &&
        payload.missionId === "MB03-MISSION-001" && payload.repository === "sgwalton87/playbook-platform" &&
        payload.operatorId === "viveca-walton" &&
        positive(gateAComment) && positive(ownerComment) && gateAComment !== ownerComment &&
        typeof a1ManifestSha256 === "string" && typeof a1BoundarySha256 === "string" &&
        [a1ManifestSha256, a1BoundarySha256].every(value => /^(?!0{64})[a-f0-9]{64}$/.test(value)) &&
        a1ManifestSha256 !== a1BoundarySha256 && signature.length === 64 &&
        signature.toString("base64") === signatureBase64, "FORWARD_DECISIONS");
    return {
        gateAComment, ownerComment,
        gate: a1GateText(nonce, a1BoundarySha256),
        executive: a1ExecutiveText(nonce, a1ManifestSha256, evidenceDigest(signature))
    };
}

export async function verifyForwardDecisions(approval: SignedForwardContinuationApproval,
    token: string, request: typeof fetch = fetch) {
    const {gateAComment, ownerComment, gate, executive} = forwardDecisions(approval);
    const start = Date.parse(approval.payload.issuedAt), end = Date.parse(approval.payload.expiresAt);
    check(start <= Date.now() && Date.now() < end && end - start <= 900_000, "DECISION_WINDOW");
    const [gateAt, ownerAt] = await Promise.all([
        readDecision(gateAComment, 95, reviewer, gate, end, token, request),
        readDecision(ownerComment, 324, owner, executive, end, token, request)
    ]);
    // GitHub records timestamps at second resolution.
    check(gateAt <= start && ownerAt >= Math.floor(start / 1000) * 1000 &&
        gateAt <= ownerAt && Date.now() < end, "DECISION_WINDOW");
}

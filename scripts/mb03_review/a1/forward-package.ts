import {evidenceJson} from "../../../pbos/master-builder/remote-attestation";
import {assertForwardCustodianKey,expectedForwardClaim} from "../../../pbos/production-runtime/mission-forward-claim";
import {verifyForwardContinuationApproval} from "../../../pbos/production-runtime/hosted-signed-mission-approval";
import {successorLineage} from "../../../pbos/production-runtime/terminal-successor-admission";
import {forwardDecisions} from "../../../pbos/production-runtime/mission001-a1-decisions";
import {MB03_PROTECTED_PACKAGE_BINDINGS} from "../../../pbos/tools/mb03-mission-package";
import candidate from "../../../infra/mb03/mission-001-forward-candidate.json";

export const missionCustody="44f5ac7bb1e41e9f979ca0733a3eae1b73bf4745151f1071c7dfda630da0e99a";
export const forwardTarget={
    repository:candidate.repository,repositoryId:1273877600,baseRef:"main",
    baseSha:candidate.publication.candidatePublicationBase,branch:candidate.publication.branch,
    path:candidate.publication.path,contentSha256:candidate.publication.contentSha256,
    expectedHeadTree:candidate.publication.expectedHeadTree,workerImage:candidate.deployment.workerImage,
    workerBinary:candidate.deployment.codexBinary,mode:"forward-continuation",taskCount:1,parallelism:1,retries:0,merge:false
};

// Keep the original mission.json intact. A1 records the digest of the canonical
// forward envelope. The controller independently reconstructs the deployment decision.
export function forwardPackage(bytes:Buffer,pem:string,manifest:string,now:number) {
    const approval=JSON.parse(new TextDecoder("utf8",{fatal:true}).decode(bytes));
    const p=approval.payload;
    assertForwardCustodianKey(pem);
    if (!bytes.equals(Buffer.from(evidenceJson(approval))) ||
        Object.keys(approval).sort().join(",")!=="gateAComment,ownerComment,payload,signatureBase64" ||
        Object.keys(p).sort().join(",")!=="a1BoundarySha256,a1ManifestSha256,commit,expiresAt,issuedAt,missionId,nonce,operatorId,repository,schema,scopeDigest" ||
        p.a1ManifestSha256!==manifest ||
        !verifyForwardContinuationApproval(approval,successorLineage,pem,new Date(now),p.scopeDigest))
        throw Error("A1_FORWARD_PACKAGE");
    expectedForwardClaim(p.nonce,p.scopeDigest);
    const decisions=forwardDecisions(approval);
    const {workerId,stateNamespace}=MB03_PROTECTED_PACKAGE_BINDINGS;
    const mission={missionId:candidate.missionId,repository:candidate.repository,environment:"DISPOSABLE" as const,
        sourceSha:candidate.originalSource,workerId,stateNamespace,attemptId:p.nonce,allowedPaths:[candidate.publication.path]};
    return {mission,scope:successorLineage.scope,approval,decisions};
}

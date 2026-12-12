# Mission 001 storage review

Proposed offline process for [#95](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7659358807). The historical [provider questions](https://github.com/sgwalton87/PBOS-CORE/blob/f20ac90e63f767a43f814bad7ecb451a48a64eb9/docs/operations/MB03-MISSION001-PROVIDER-REVIEW-2026-12-12.md) remain open. No live evidence is trusted in this revision.

## Provider assessment on December 12

Google's [Storage discovery document](https://storage.googleapis.com/$discovery/rest?version=v1) revision 20261207 lists generation inputs for objects.insert and exposes no dry-run parameter for that method. Its objects.testIamPermissions description does not guarantee CREATE evaluation on absent names. [Policy Troubleshooter](https://docs.cloud.google.com/iam/docs/troubleshooting-access) excludes Storage ACLs, IAM Unified Access Policies and VPC Service Controls from its analysis. An operator must establish which exclusions apply. A policy comparison alone cannot close the runtime question.

[Insert](https://docs.cloud.google.com/storage/docs/json_api/v1/objects/insert) requires DELETE in addition to CREATE for overwrite. [Generation conditions](https://docs.cloud.google.com/storage/docs/request-preconditions) define zero, equality and mismatch behavior. [Resumable failures](https://docs.cloud.google.com/storage/docs/performing-resumable-uploads) can follow later permission changes. These sources leave the precise initiation and recheck phases unresolved. This design removes dependence on resumable equivalence.

## Independent review procedure

1. Staging IAM administrator obtains a provider answer on supported exact-name decisions, including absent objects. Preserve the original provider reference privately. Stop if conditional IAM, inherited access, managed folders, deny rules, applicable access boundaries or runtime context cannot be resolved. No upload, live probe, or change to logging is approved here.
2. The administrator records fresh configuration and actual execution context separately. Bind the principal, image, job revisions, environment and policy versions in authenticated exports. Resolve the retained bytes' actual SHA-256 before assessing its destination. If unknown, stop. A prefix sample cannot stand in for it. Additional retained objects require separate coverage.
3. Engineering maps the provider findings to the ordered storage plan. Require 24 exact decisions including state CREATE and DELETE, lock release, and neighbor isolation. Every result needs a unique lookup reference within the authenticated source. Ambiguous 403s are insufficient.
4. Separately authorized fixture operators supply five provider-correlated media cases on disposable resources only. Require successful absent creation, failed duplicate, successful current replacement, failed stale replacement and explicit permission denial. Verify actual before/after generations and unchanged controls. A fixture never establishes destination access. No fixture run has been authorized.
5. An independent validator retrieves originals directly from the provider, authenticates provenance, resolves each reference and checks the normalized mapping, timestamps, context and policy hashes. Compare SHA-256 of the exact private source archive and the canonical JSON packet digest. Any unsupported claim or drift stops review. A digest alone cannot authenticate the provider.
6. For this prototype, only separately reviewed code can pin a canonical packet digest to the authenticated source SHA-256 under each of policy, authorization and generation. No caller-supplied pins. PlaybookNoReply must independently accept that packet on Core #95 after all observations. A separately verified review record must bind reviewer ID, issue, comment ID, exact digest, verdict and time. Never commit private exports. The test fixtures illustrate the format. Test-only pins have no authority.

The proposed 900-second ceiling is provisional. Do not extend it to accommodate slow review. The current implementation checks consistency against manually authenticated pins. It has no native Google signature verification or automatic GitHub review ingestion. Before operational use, agree on the provider export format, trusted distribution and freshness window with the independent reviewer. If review cannot complete in time, design a separately approved authenticated receipt channel. Keep the trust store empty until then.

## Reproduction

Run from the repository root with Python 3 and Node available.

```sh
python3 -B -m unittest discover -s scripts/mb03_review -v
python3 -B scripts/mb03_review/provider_evidence_review.py PACKET_JSON PRIVATE_SOURCE_ARCHIVE
```

The first command runs synthetic tests. The second reads local files only. Nonzero means blocked or incomplete. Even a successful storage review cannot authorize execution. Gate A, a fresh preflight, personal custodian signing, nonce validation and executive dispatch approval remain separate governed decisions. No code here invokes the controller or changes either flag.

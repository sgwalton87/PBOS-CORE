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
6. The validator attests to the entire normalized packet after authenticating all originals. PlaybookNoReply then records an independent decision for that packet on Core #95. A reviewer signature covers the decision and the exact validator receipt. Keep private exports and private keys outside the repository.

## Prepare once

From the repository root, use the actual rehearsal job, storage UUID and Cloud Run execution environment. The offline command requires CLOUD_RUN_JOB, PBOS_REHEARSAL_STORAGE_ID and CLOUD_RUN_EXECUTION. Leave the path blocked if the execution or evidence value is unknown. Never predict a future execution ID.

```sh
node_modules/.bin/tsx scripts/mb03_review/prepare.ts INPUT_JSON PRIVATE_ARTIFACT
```

The command creates a new private file with exclusive creation and prints the bucket, object name, SHA-256 and expiration in Unix milliseconds. Treat the exact file as immutable. Editing, adding a newline or re-encoding changes its digest. Keep the reviewed digest separately. The mb03.retained.v1 envelope contains the value, job, execution, bucket, evidence prefix, preparation time and retention deadline. The provisional 900-second preparation window is added to the 90-day minimum so the full retention period remains at upload time. Expiration requires a fresh preparation and fresh review.

The rehearsal writer refuses implicit preparation via preserve(value). Its lower-level preservePrepared(body, expectedDigest) checks integrity and routing before identity lookup and again before POST. Only an independently authorized caller may supply the reviewed digest and exact UTF-8 body. The protected rehearsal adapter described below requires independent approval and an unspent database slot. In particular the existing rehearsal mount probe cannot upload newly generated evidence through the old path. Non-rehearsal callers retain immediate publication. No retained object is rewritten.

## Validate a packet

Run from the repository root with Python 3 and Node available.

```sh
python3 -B -m unittest discover -s scripts/mb03_review -v
python3 -B scripts/mb03_review/provider_evidence_review.py PACKET_JSON PRIVATE_SOURCE_ARCHIVE PRIVATE_ARTIFACT
python3 -B scripts/mb03_review/provider_evidence_review.py PACKET_JSON PRIVATE_SOURCE_ARCHIVE PRIVATE_ARTIFACT --receipts RECEIPTS_JSON
```

Use the [synthetic fixture](test_provider_evidence_review.py) as the field reference for mb03.media.v2. Packet evidence and source are lowercase SHA-256 of the exact artifact and private source archive. The observation window must fit within the artifact lifetime. The unsigned check emits the packet digest and exits nonzero even for structurally valid evidence. Prior v1 packets and per-packet pins cannot be reused.

## Detached signatures

The [verified public identities](https://github.com/sgwalton87/PBOS-CORE/issues/139#issuecomment-7666324299) in `a1Keys` apply only to MB03-MISSION-001 under A1. Legacy storage v2 reads only `keys`, which remains empty. Both check the same `revoked` list. Only a separately reviewed code change may install independently authenticated, distinct raw Ed25519 public keys as lowercase hex under validator and reviewer. The verifier never accepts trust roots from inputs. The signature tests use ephemeral synthetic keys in memory.

Each receipt is a JSON object with a signature field containing a lowercase hex Ed25519 signature. Sign the UTF-8 string returned by signing_message(role, unsignedReceipt). This is mb03.storage.v2/ROLE/HEX where HEX is the SHA-256 of the ASCII JSON encoding produced by Python json.dumps with sorted keys and compact separators. Use this same digest function for the complete packet and signed validator receipt.

- validator includes packet (packet digest), time and verdict AUTHENTICATED_ALL_24_AND_5. Sign after all observations. The attestation covers the policy, context, all exact decisions and media outcomes via the packet digest.
- reviewer includes packet, validator (digest including the validator signature), time, reviewer (numeric reviewer ID), issue (95), comment (positive comment ID) and verdict ACCEPT_STORAGE_EVIDENCE. Sign after checking the corresponding independent decision.
- RECEIPTS_JSON contains validator and optionally reviewer. Only both valid signatures produce exit zero. Receipt times use RFC 3339. The checker rechecks expiry after signature verification.

The validator is responsible for authenticating Google's original evidence. The reviewer is responsible for the GitHub decision. The verifier checks their signatures and bindings offline. It does not contact either service. Rechecking the same artifact is read-only and never spends a nonce. Even successful storage review always returns authorizedToExecute false and protectedAdmission BLOCKED. Gate A, a fresh preflight, personal custodian signing, nonce validation and executive dispatch remain separate.

## Proposed operational handoff

This revision implements an offline-tested adapter. No live trust roots, approval service, database objects or grants are installed. The [fixture proposal](LIVE-FIXTURE-PROPOSAL.md) needs a separate decision.

1. The administrator independently authenticates two separate key owners and fingerprints out of band. A reviewed release must pin the [trust registry](../../pbos/master-builder/mb03-storage-trust.json). Each entry in `keys` or `a1Keys` (validator or reviewer) requires owner, publicKey, validFrom and validUntil. Use unique immutable owner IDs, with github:359396399 for the reviewer. Never reuse mission signing keys. Use UTC timestamps with seconds or exactly three fractional digits and Z. Put revoked key hex values in revoked. For rotation or compromise, immediately withdraw all outstanding grants, stop affected workers, rotate the registry and retire stale images before any new grant. Registry changes alter the binding hash. The embedded registry cannot learn external changes by itself.
2. The independent validator verifies Google originals and the reviewer checks the exact GitHub decision. Run the signed Python check with the additional option `--handoff NEW_PRIVATE_PATH`. Only a successful full review creates a new private candidate file. Keep it off GitHub. It includes the original UTF-8 body, canonical proof, binding and bindingSha256. The proof contains only the packet and detached receipts. The source archive stays with the independent validators. A candidate carries no grant.
3. An independent admission authority must reproduce the full Python check including archive, 24 decisions and five media controls. Compare its binding and digest to the candidate. Verify the current context and policy hashes, approval scope, principal, provider references, retention, runtime, signed mission approvals and non-revocation. Runtime rechecks the signed packet digest, receipts, scope, target and binding against this decision. It does not independently retrieve provider records. If the execution ID or final bytes are unavailable, stop. Do not preapprove a placeholder.
4. Only after separate explicit admission may that authority provision one private slot by a separately reviewed mechanism. The [database proposal](storage-slots.sql) is outside migrations. The owner must be a restricted non-login role separate from the runtime. Grant the dedicated rehearsal role only schema usage and the two specific functions after review. No table rights, ownership, general grants or write privileges for callers. Do not deploy this schema to a database where the runtime can assume its owner. No slot issuer is provided. Never insert a review report as a grant.
5. A slot binds the exact attempt, execution, SHA-256 of the UTF-8 evidenceJson(value) from the original body, bindingSha256, unmodified body and proof strings, approval reference and narrower validity interval. Use an independent random UUID. Never use a signing nonce. Deny supersession by withdrawing the existing slot, never editing or resetting it. Require a new attempt or execution for replacement. Only approved actors may mark withdrawal. The withdrawal check is immediately before POST and cannot cancel an already in-flight operation.
6. The protected rehearsal composition supplies only the narrow database adapter. It checks trust after identity and journal inspection, before worker execution. The signed handoff is required at publication, even when a logical value is regenerated. Direct publication through the governed instance is refused. An atomic claim burns the slot before storage credential lookup. Recheck authorization, signatures, expiry, route and bytes after lookup. On ambiguity, preserve consumption and reconcile. Never retry a claim. The mount probe stays blocked. Existing mission approval, nonce and dispatch controls remain separate.

The disposable PostgreSQL test runs on a private Unix socket in CI. The local suite uses synthetic keys for the cross-language handoff. The tests do not authorize any provider action. Protected image publication must remain on hold pending independent release review.

# Mission 001 dispatch reservation

[Executive scope](https://github.com/sgwalton87/PBOS-CORE/issues/324#issuecomment-7660826454) · [Independent design decision](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7660975270)

This is undeployed source for the launcher, operation observer, controller and evidence publisher. No operational grants or schema changes have been applied. SQL never authenticates a cloud identity or certifies an approval. Each service must independently obtain the approved inputs. Role-specific private entrypoints are packaged in the inert [host image](../../../Dockerfile.mb03-a1-hosts). See the [current checklist and handoff](review/checklist.md).

| Actor | Sole capability | Required evidence before calling |
|---|---|---|
| Issuer | Insert only signed, immutable input columns through a restricted service | Gate A, release pins, custody signature, expiry and separate dispatch decision bound to the same manifest |
| Launcher | reserve, begin_launch, attach_operation | Freshly re-read job, image and policy pins, live revocation check, approved cost, journal and operator checks |
| Provider observer | bind_execution | Exact launch operation linked to that reservation, authenticated resource, service account, actual image, generation, single task and zero retries |
| Controller | binding_status, enter_once, entry_current, worker_current, runtime_credentials, submit_bytes, delivery | Attested task identity matching that binding and current signed package |
| Independent publisher | claim_bytes, begin_upload, complete_bytes | Signed rule, original signed package, independent current authority, provider receipts and exact destination |
| Emergency operator | revoke_attempt | Authenticated stop request |

Use separate roles with no owner inheritance, table updates, schema creation or cross-role execution. The NOLOGIN owner requires the narrow nonce and lease column reads specified in the [state service contract](mutation-service.md). Keep live_worker and claim_current private to that owner. No role may clear a reservation. Commit each transition before acting on its result. A null, false, error, timed-out commit or ambiguous response never permits another launch. Retain the original operation reference privately for read-only reconciliation.

The controller must remain inert until the observer binds the execution. Arrange the observer independently of task completion. Waiting for the launch operation to finish before binding would deadlock the task. If the authenticated execution cannot be correlated while the task is running, stop. Never select the most recent execution. The observer accepts only the staging project ID or its fixed project number. SQL extracts the short execution name for the controller and storage slots. Publication receipts retain the full resource path. The suffix follows the existing controller rule of lowercase letters and digits within a 63-character name.

The existing [package](../../../pbos/tools/mb03-mission-package.ts) equates storage ID and nonce. The reservation UUID is separate. Leave atomic nonce consumption to the [existing admission path](../../../pbos/production-runtime/hosted-approved-mission.ts). A read of nonce absence does not lock that ledger. Disable alternate launch paths before activation. Never amend a spent nonce or reissue for this attempt.

The issuer must pin SHA-256 of the exact signed mission file bytes in package_sha alongside the approved manifest digest. The controller hashes the same buffer it parses. The digest of the manifest is obtained from the independent row after binding, avoiding a self-referential job environment variable. Read-only status polling waits up to 30 seconds or signed approval expiry, whichever comes first. Each database call has a four-second timeout. No entry retry is allowed. A late or ambiguous entry stays spent.

The controller checks the private entry capability at startup, lease acquisition, renewal, fence checks, nonce recording and evidence claim and publication checks. It does not include the capability in receipts. Cleanup retains the original lease release path.

## Dispatch and observation

[observer.ts](observer.ts) requires separate authenticated hosts. The launcher checks the live approved pins, reserves once, consumes the send transition and passes only the reviewed job name and etag to a non-retrying Cloud Run v2 RunJob transport. Persist the operation reference immediately. The observer independently reads that operation and the exact named execution. [Google declares Execution as the operation metadata](https://github.com/googleapis/googleapis/blob/master/google/cloud/run/v2/job.proto). A pending observation permits bounded GETs of that operation until expiry. Never replay the launch. A changed deployment, missing identity or unknown outcome blocks further action.

The approved inputs must include the digest of the canonical v2 task template, resolved container image, generation, creator and etag from a fresh authenticated read. Never use the observed candidate as its own expected value. Verify the normalized v2 fields with provider evidence before release. The controller requires the signed lost-ack drill and writer bot 365019426 for this attempt.

## Independent evidence publication

The old media packet verifier remains available for historical review. A1 sends the exact frozen bytes to a private single-use SQL row, with the current worker lease and consumed nonce. The controller polls for a signed delivery receipt. It never invokes the old pre-created slot lookup for A1. Keep its evidence mount read-only and independently establish that it cannot write the evidence prefix directly.

Run [publisher.ts](publisher.ts) separately with no worker or controller access to its database role, validator signer or storage credentials. The reviewer signs the deterministic rule before execution. The validator signs the exact delivery receipt afterward. Both use the reviewed trust registry and distinct A1 domains. The publisher verifies the independently supplied package, provision, return, exact output digest, disposal and live worker fence. Only the digest-derived create-only destination is allowed. A successful response must match the object name, generation, size and MD5. The retain adapter must archive provider metadata privately and return its SHA-256. A provider reply is still subject to independent audit correlation.

No second publication follows an ambiguous response. On failure preserve the spent claim, private candidate and available provider records for read-only reconciliation. Failure or cleanup evidence must not use a second protected upload. Never log database parameters, claim IDs, bearer values or raw receipts. Apply approved private retention and removal policy to the candidate row.

## Role entrypoints and release

- [Independent issuer and custodian](issuer.ts). The offline projection uses the authenticated inert job snapshot. Gate A covers exact containment, the base generation and the permitted template change. The final package binds the observed replacement and numbered secret references. Activation is a separately controlled release operation.
- [Cloud Run launcher and observer](cloud-run-host.md). They run under distinct identified workloads. Only a reserved, independently admitted job may be submitted. Archive and follow only its original operation.
- [Independent publisher](publisher-host.md). Match the execution and authority, verify the worker's signed output and disposal, exchange for an exact-object credential, and preserve original evidence.
- [State, lock and journal service](mutation-service.md). Permit only the independently constrained mutation and deny the controller direct storage mutation rights.
- [Independent post-run reader](retrospective.md). Preserve private originals in an exclusive local file. Verify each credential at its provider even if Secret Manager reports it disabled.
- [Storage matrix](storage-matrix.md). Includes all 24 routes and operations with their evidence and outstanding provider decisions.

## Isolated verification

The [provider-review workflow](../../../.github/workflows/mb03-provider-review.yml) checks out the exact PR head, verifies a pinned storage emulator, and uses real PostgreSQL with isolated roles and a local TLS server. The connected-hosts scenario runs through one manifest and database with synthetic provider responses. The loopback emulator separately persists and returns the frozen bytes. Docker CI builds the private hosts, loads their entrypoints with networking disabled, and checks the inert default command. No Docker or SQL fixture establishes staging identity or provider decisions.

[Gate readiness and release prerequisites](review/checklist.md) · [Custody issue](https://github.com/sgwalton87/PBOS-CORE/issues/139)

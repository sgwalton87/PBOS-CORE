# Mission 001 storage evidence for independent review

**Gate A remains blocked.** The staging IAM administrator owns the provider determination requested in [the December 12 review](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7658740504). This record confers no execution authority. It describes a historical snapshot. Revalidate every live input immediately before an independently authorized operation.

## What the client actually sends

The [probe](../../containers/mb03-controller/resumable_create_permission_proof.py) supplies object name and generation on an initiation POST with `uploadType=resumable`. On expected success it cancels the session without uploading bytes. A 403 alone does not identify which permission failed. The [offline verifier](../../containers/mb03-controller/session_proof_receipt_reconciler.py) deliberately leaves effective access unverified.

All four protected write paths use a different request, a single data-bearing JSON API `objects.insert` with `uploadType=media`. These are source observations at PBOS Core e38296380c9983dcf081f0a5fffd07356197be9c. The reviewed probe image remains tied to e9a2a88de4f10d130797832774c83d7581a7d5fa. No new image or live proof was requested.

| Case | Writer | Generation condition | Boundary |
|---|---|---|---|
| 1 | [Replace state](../../pbos/genesis-state/gcs-state-request.cjs#L125-L149) | Current generation | Overwriting requires CREATE and DELETE. A stale generation must fail. |
| 3 | [Acquire lock](../../pbos/genesis-state/gcs-state-request.cjs#L125-L149) | Zero | Normal acquisition requires absence. Release uses DELETE fenced to the acquired generation. |
| 7 | [Archive evidence](../../pbos/master-builder/gcs-hosted-evidence.ts#L62-L97) | Zero | Actual object uses the digest of retained bytes. The all-zero probe name is a sample of a prefix grant. |
| 9 | [Reserve journal](../../pbos/master-builder/remote-dispatch-journal.ts#L196-L203) | Zero | Attempt-specific reservation. Never use a real reservation for a test. |

## What Google documents

- [Objects.insert](https://docs.cloud.google.com/storage/docs/json_api/v1/objects/insert) distinguishes media and resumable requests. Replacing an object also requires storage.objects.delete. Supplying a parameter on the first POST does not establish when its condition is evaluated.
- [Request preconditions](https://docs.cloud.google.com/storage/docs/request-preconditions) define generation zero as requiring no live object. A nonzero match binds the operation to the specified generation. A mismatch yields 412. This describes operation semantics, without establishing that initiation checks the precondition.
- [Resumable uploads, Failure handling](https://docs.cloud.google.com/storage/docs/performing-resumable-uploads) explicitly describes a possible later 4xx following changed bucket permissions. A session URI is sensitive. Never include it in receipts. This warning leaves the exact permission and generation evaluation stages unresolved.
- [Audit logging](https://docs.cloud.google.com/storage/docs/audit-logging) says Data Access logging requires enablement. The project policy exposed no Storage or allServices audit configuration, and the default logging bucket reported 30 days of retention. Two 30-day queries returned no visible Storage Data Access records or Storage records for the runtime principal. Neither result proves absence of traffic. Historical configuration, inherited settings, exclusions and caller visibility can affect coverage.

## Scope and snapshot

The rehearsal principal is `pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com`. Attempt `1de355a4-a25a-44bd-8086-ba546b5613b0` and neighboring control `9397d8a8-a7d8-4274-a72b-7f7490fb2543` use the [pinned plan](../../containers/mb03-controller/rehearsal_storage_access.py#L51-L101).

The state writer role contains CREATE and DELETE on the exact state and lock under the reviewed condition. The creator role contains CREATE and is bound to the attempt evidence prefix and the exact journal name in their respective buckets. The additional journal metadata role contains storage.buckets.get only. A viewer binding is present on the current attempt folder. These are policy observations. The full effective principal decision remains open.

On December 12 at 20:05:03 UTC, operator metadata GETs using the reviewed reader confirmed case 1 generation 1796885104160993 and case 18 generation 1796753211994893. Neither returned an active temporary or event-based hold. The other ten CREATE destinations returned exact-object absence. No runtime token, upload or cancellation was used. This is one snapshot, not paired proof.

| Expected outcome | Case indices from the plan | Effective evidence |
|---|---|---|
| CREATE allowed | 1, 3, 7, 9 | Open |
| CREATE denied | 10, 12, 13, 17, 18, 20, 22, 23 | Open |
| Non-CREATE allowed | 0, 2, 4, 5, 6, 8 | Open |
| Non-CREATE denied | 11, 14, 15, 16, 19, 21 | Open |

## Questions for Google Cloud Support

For JSON API objects.insert with conditional object-name IAM, does a successful resumable POST require authorization against the supplied destination at initiation? When is DELETE evaluated on overwrite? When are zero and nonzero ifGenerationMatch enforced? Which checks repeat if an object or policy changes before completion? Does Google guarantee equivalence with a media insert under identical inputs? Please identify a supported non-mutating way to observe the principal's authorization on an exact absent object and on an existing object, or explicitly confirm the limits. Cite a documented guarantee or sanitized provider reference for each answer.

## Proposed alternative for independent review only

1. Separate principal authorization from generation semantics. Ask Google for a read-only exact-resource decision under the actual policy, principal and evaluation context for all 24 cases. Record case, time, policy version, object, permission, grant or denial reason and provider reference. Account for inherited grants, deny policies, conditions and managed folders. Leave any unsupported decision open. The existing [GET-only path](../../containers/mb03-controller/runtime_object_iam_probe.py#L16-L35) cannot prove CREATE.
2. If empirical validation of media semantics is required, seek **new, explicit authority** for an isolated nonmission fixture with disposable data and distinct identities and resources. Compare create-only behavior with and without a live object, current and stale overwrite generations, and a denied destination. Require provider-correlated outcomes and unchanged controls. A replica cannot prove actual protected-name grants. Do not repurpose the conditional session authorization.
3. Submit both evidence sets for independent review. If exact-name access cannot be established safely, keep Gate A closed and request a revised design. No protected target may be written to close this gap. Only an accepted method and separate fresh preflight can precede a permitted proof. Gate A, personal signing and executive dispatch are separate decisions.

## Offline reproduction

Run from PBOS Core with locked dependencies installed.

```sh
npx --no-install vitest run pbos/tools/tests/mb03-rehearsal-storage.test.ts pbos/master-builder/tests/mb032-vercel-canary.test.ts pbos/master-builder/tests/gcs-hosted-evidence.test.ts
python3 -B containers/mb03-controller/resumable_create_permission_proof.py --attempt-nonce 1de355a4-a25a-44bd-8086-ba546b5613b0 --neighbor-attempt-nonce 9397d8a8-a7d8-4274-a72b-7f7490fb2543
```

The tests inject synthetic responses. The second command must return MB03_REVIEW_ONLY_NO_PROVIDER_CALLS with authorizedToExecute false. Neither is provider authorization.

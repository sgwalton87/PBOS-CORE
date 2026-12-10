# MB-03 generation-50 exact-attempt staging review (NON-EXECUTING)

**Status:** REVIEW ONLY / BLOCKED FOR DISPATCH.  
**Attempt proposed, not approved:** `1de355a4-a25a-44bd-8086-ba546b5613b0`.  
**Source:** `sgwalton87/PBOS-CORE@cafa7f12ad00f8e8bd9bd4bf07854a8fdf6bd8f4`.  
**Governing issue:** https://github.com/sgwalton87/PBOS-CORE/issues/95.  
**Owner authorization for preparation:** https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7575524226.  
**Independent non-executing remediation approval:** https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7575416236.

This is a reviewable description of the **differences** between the authenticated live staging baseline and a future attempt-specific configuration. It is not an executable manifest, an IAM grant, a signature, a lease, a reservation, a mission admission, or permission to deploy. Reuse the existing PBOS controller, workers, reviewers and state lineage. Never initialize a replacement Genesis state. No original Genesis writes or production changes.

## Preserved accepted evidence

- Gate 3: eight writer-permission tests independently accepted. https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7575097812
- Current-attempt FUSE read/list and neighboring-attempt denial independently accepted **for the previous attempt only**. https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7573536170
- Prior disposable lost-acknowledgment PR recovery accepted within its historical scope. https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7456024084

Do not rerun those fixtures. Their approval does not transfer to an altered attempt or IAM/job image.

## Authenticated read-only baseline

| Input | Observed value / status |
| --- | --- |
| Core main | `cafa7f12ad00f8e8bd9bd4bf07854a8fdf6bd8f4` |
| Protected controller | `pbos-mb03-playbook-codex`; generation 50; 34 executions; `PBOS_MISSION_EXECUTION_APPROVED=false` |
| Controller OCI index | `sha256:ce27d24d25f4e2111d6ba9e1b291ed805270fc674b9e5af5c54a7741b17c2c38` |
| OCI provenance | GitHub Actions run https://github.com/sgwalton87/PBOS-CORE/actions/runs/48105892098; downloaded raw `mb03-controller-manifest.json` SHA-256 equals controller OCI index digest |
| Protected rehearsal job | `pbos-mb03-playbook-rehearsal`; UID `485557e6-0c7a-4bfa-9a7c-178a996e7b38`; generation 25; 22 executions |
| Rehearsal image | Same immutable controller image digest as above |
| Rehearsal flags | `PBOS_MISSION_EXECUTION_APPROVED=false` and `PBOS_REHEARSAL_EXECUTION_APPROVED=false` |
| Rehearsal command/args | Existing `mb03-stage-secrets` entrypoint; `--verify-rehearsal-bindings` (no dispatch) |
| Worker image configured | `vcr.vercel.com/pbos-genesis/the-playbook/pbos-mb03-playbook-worker@sha256:d3e2be0f9ca1b27e5fc839bef3f42fdafed1a04a4c227b600faf5110cae87b52` |
| Worker binary digest configured | `b76a027d6b210f9a8da7aaf321dd235c700f0ef7a794d4a5314b9af6c134f0f0`; actual executed binary not yet attested for this attempt |
| Broker | `pbos-mb03-model-broker`, latest ready revision `pbos-mb03-model-broker-00006-jp7`; live image `sha256:ce7438b2649eb2f05c9f17fa46edcb3964fe1a787cb56f22636817efd8b55b0a` |
| Model & source | `gpt-4.1-mini`, pinned Playbook source `b2c2259d67f30ca068f32cd1889542991f294e42` |
| Source model lease policy | Full rehearsal allows **3** responses with worker policy; acknowledgment drill has separate **2** response limit; source alone is not runtime proof |
| Rehearsal state/evidence GCS FUSE mounts | Both pinned to prior attempt `9397d8a8-a7d8-4274-a72b-7f7490fb2543`, not the proposed attempt |
| Rehearsal bucket IAM | Worker object-creator and state-writer IAM conditions pinned to prior attempt; latest read policy etag `CBY=` |
| Managed folders | Exactly one existing managed-folder prefix, the prior attempt `rehearsals/9397d8a8-a7d8-4274-a72b-7f7490fb2543/` |
| Prior state SHA | `d0d7928b73c34cc46bcbbef9c103ce2c4f724d352fe28728c9a63ab92e2b1fb3` (do not reuse as a new attempt's seed) |
| Journal successor-3 slot | The historical Mission 001 forward slot did **not** exist in authenticated GCS metadata (404); **not a claim** |
| Publication base | `sgwalton87/playbook-platform@1c313d5f1ce98569a2db940ee7a64e311459c1bf`; worker source remains `b2c2259d...` |
| One-file target | `docs/pbos-missions/MB03-MISSION-001.md`; blob `7e046b0a3b1526a8a683eef2e3a9991c40325094` identical at pinned source and publication base |
| New Mission 001 branch | `pbos/mission-MB03-MISSION-001` absent in authenticated branch search |
| Local Mac | Checkout `48550b8753ceeac3b19d16fff9fe428ad985f07e` differs from Core main; approx. 65 MiB disk free. Do not run unpinned, disk-intensive local builds |

## Exact plan for a NEW, distinct disposable staging attempt

**No changes may be applied from this document without exact independent review followed by executive authorization.**

1. **Freeze a real attempt-specific input/seed.** Provide a distinct disposable state seed, hash, mission scope, signed owner/custodian approval, expected single-file output and destination. Do not copy, overwrite or adopt the historical attempt's seed, nonce, state digest, credential versions, lease or reservation.
2. **Prepare, but do not apply, a rehearsal Cloud Run job-spec diff.** Preserve job identity, immutable controller image, workload service account, other volumes and secret references. Propose changing only the old attempt's two GCS FUSE `only-dir` paths to `rehearsals/1de355a4-a25a-44bd-8086-ba546b5613b0/state` and `.../evidence`; align `PBOS_REHEARSAL_STORAGE_ID`, `PBOS_STATE_NAMESPACE`, the verified `PBOS_REHEARSAL_STATE_SHA256`, **and the new disposable seed's privately held `PBOS_DISPOSABLE_AUTHORITY_ID`**. The earlier five-field candidate is superseded by the six-field offline manifest; do not apply its hashes. The new **offline disposable state SHA-256 is verified** as `d27b69ca1bceecc9d3885469b6e2cb7dd6681099b3d8ae845a1ed040a60d279f` (669 bytes), as recorded in `docs/reviews/MB03-GEN50-OFFLINE-SEED-MANIFEST-VERIFICATION.md`. Offline manifest SHA-256 is `8afe4782c579a52525afd5e6d9f9f35a3194abba49b402ddfd761057d095298b`. **Neither hash proves provider staging, independent approval, or a deployable full job specification.** Keep `PBOS_MISSION_EXECUTION_APPROVED=false` and `PBOS_REHEARSAL_EXECUTION_APPROVED=false` through non-executing preparation. Verify any additional mission input, database and observation pins before freezing the actual diff. Job generation is not assumed; read back after separately approved compare-and-swap.
3. **Prepare, but do not apply, attempt-specific access.** Propose a new managed folder `rehearsals/1de355a4-a25a-44bd-8086-ba546b5613b0/` under the same protected rehearsal bucket, with `roles/storage.objectViewer` only on that managed folder for the existing worker identity, so FUSE GET/LIST can be attempted without bucket-wide access. Prepare separately reviewed exact-prefix object creation for evidence and exact-object state/lock create/replace/delete authority. Preserve all unrelated IAM bindings. Treat `CBY=` as a previously observed etag, not a standing CAS authorization; refresh it immediately before any reviewed mutation.
4. **Journal, lease and signature preconditions.** Confirm target object absence under the *actual authorized workload identity*; do not reserve until final signed decision. Bind a new signer-controlled nonce, owner identity, custody, restricted short-lived credential scope, durable Neon fencing/lock, and one create-only journal write to the exact reviewed attempt. Prior `.successor-3` absence is not by itself proof of permission to claim or of a correct rehearsal journal path.
5. **Worker proof and publication.** Verify immutable executed worker image, binary digest and the reviewed full-rehearsal 3-response broker lease under bounded execution; source policy alone is not proof. Restrict the worker to one reviewed file and one GitHub draft PR, verify output bytes and SHA, exact draft head and independent CI. Reconcile missing GitHub acknowledgments under the same lease without a second create; do not treat previous drill's acceptance as fresh evidence.
6. **Full stage ledger and shutdown.** Require SELECT, PLAN, BUILD, TEST, VERIFY, DOCUMENT, PROPOSE; independent provider execution ID/UID and image, durable checkpoint, job and object generations, lease fencing, recovery, Sandbox shutdown, credential retirement and original Genesis preservation.
7. **Independent acceptance** of the real completed rehearsal, then separate review of the additional repeatability/certification gates for MB-03.

## Required review decisions before any mutation

| Checkpoint | Owner | Required evidence/decision |
| --- | --- | --- |
| Stage job/IAM diff review | Authorized operator prepares; **PlaybookNoReply independently reviews** | Exact exported job spec, diff, existing/target IAM, managed-folder scope, provider image digests, seed SHA, hashes, positive/negative tests, preservation controls; APPROVED or BLOCKED |
| Staging rebind authorization | **Executive Director** | Approve only the exact independently reviewed job/IAM plan and narrowly scoped staging changes; not a full rehearsal dispatch |
| Provider rebind/readback | Authorized operator | CAS against fresh job resource version and IAM etag; complete independent readback of job/volume, managed folder and permissions; stop on drift |
| Sign and admit | Custodian uses private signing utility; independent security reviewer verifies; **Executive Director issues exact-attempt execution authorization** | Fresh signed envelope, custody acceptance, nonce, lease, unconsumed reservation, narrow credential scope and expiration; no key transfer |
| Dispatch | Authorized operator | Exactly one reviewed disposable rehearsal; stop if any guard unverified |
| Acceptance | **PlaybookNoReply** | Actual seven-stage receipt, single draft PR, exact-head CI, broker/worker traces, interruption/duplicate protection, Genesis integrity and shutdown; ACCEPTED or BLOCKED |

## Non-negotiable separated Mission 001 gate

The current Core source deliberately rejects real forward continuation through `assertForwardExecutionAuthorized()` (`FORWARD_EXECUTION_NOT_AUTHORIZED`). This review-only rehearsal preparation **does not** change that guard and is not Mission 001 admission. After independently accepting the rehearsal, a distinct reviewed source/approval path must safely implement the authorized admission without bypassing constitutionally required human judgment. Source: https://github.com/sgwalton87/PBOS-CORE/blob/cafa7f12ad00f8e8bd9bd4bf07854a8fdf6bd8f4/pbos/production-runtime/mission-forward-claim.ts.

**Stop on** missing signatures or new seed, unverified FUSE/IAM conditions, mismatched source/image, stale lease/nonce, ambiguous journal creation, inability to independently attest worker or GitHub draft, incomplete protected evidence or Genesis drift. No original Genesis change, production deployment, credential issuance, mission execution, privileged environment flip or automatic merge is permitted by this review-only artifact.

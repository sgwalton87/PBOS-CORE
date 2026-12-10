# MB-03 generation-50: offline rehearsal seed and manifest verification

**Classification:** Operator evidence; NON-EXECUTING, NOT LIVE-DISPATCH AUTHORITY.  
**Proposed attempt:** `1de355a4-a25a-44bd-8086-ba546b5613b0`.  
**Reviewed PBOS-CORE source:** `cafa7f12ad00f8e8bd9bd4bf07854a8fdf6bd8f4`.  
**Governing issue:** https://github.com/sgwalton87/PBOS-CORE/issues/95.  
**Review PR:** https://github.com/sgwalton87/PBOS-CORE/pull/319.

## Evidence completed — without provider mutation

1. Used existing `pbos/tools/mb03-rehearsal-state.ts` in the exact pinned, detached Core worktree on the authorized Mac to generate a **new disposable synthetic Genesis state**. The canonical/original Genesis state was not read or modified by this operation.
2. Exact state length: **669 bytes**. SHA-256: `d27b69ca1bceecc9d3885469b6e2cb7dd6681099b3d8ae845a1ed040a60d279f`. Private seed-receipt SHA-256: `c62ec48813b1da47a66cd1c8ba15882c83c24a64441085b6fd5c463a4ba00b6e`. Both private files remain on the operator Mac; no seed bytes, private authority identifier, signer key or credentials are in this PR.
3. Called existing `inspectRehearsalState` without exposing the synthetic authority identifier in command-line arguments. Result: **`REHEARSAL_SEED_ADMISSION_VERIFIED`**, queue head `MB03-MISSION-001`, matching disposable authority, correct namespace. Both mission and rehearsal execution approvals are **false**.
4. Using the authenticated live generation-50 signed-controller export, the verified state and a metadata-only reference set from the previous rehearsal (no credential values), ran the existing `containers/mb03-controller/rehearsal_manifest.py --render-inputs` **offline**. Result: **`REHEARSAL_READINESS_MANIFEST_VERIFIED`**. Proposed manifest SHA-256: `8afe4782c579a52525afd5e6d9f9f35a3194abba49b402ddfd761057d095298b`.
5. Independently re-invoked the same source verifier in `--rehearsal-job` mode against the rendered private manifest and the same verified seed. It returned `REHEARSAL_READINESS_MANIFEST_VERIFIED` and the exact same manifest digest.
6. Created a separate **offline negative control**, modifying only the new rehearsal state-mount `only-dir` back to the old attempt UUID. The verifier rejected it with: **`Manifest verification held: Controller direct write differs from stateDestination mount`**. No negative control was uploaded or executed as a job.

## Evidence boundary and remaining prerequisites

The verified offline manifest is **not deployable authority**. Its credential references came from the currently deployed prior rehearsal for structural validation only. They are **not** a fresh signing/custodian decision, a new credential grant or approval to reuse retired/old versions.

Before staging cloud mutations: independently review the exact new seed/manifest hashes and the IAM/FUSE/journal CAS plan at `infra/mb03/gen50-rehearsal-iam-job-cas-1de355a4.review-only.json`; obtain explicit separately scoped owner + independent authorization for the **exact** job, IAM and managed-folder changes; validate current provider etags/generations and preserve original state and historical objects.

Before a one-shot rehearsal dispatch: verify current worker binary/image and three-response behavior; bind the new signer/custodian, nonce, durable lease, unused journal reservation and one-file/one-draft-PR publication scope; secure separate executive exact-attempt dispatch approval. Require seven-stage ledger, exact-head CI, recovery evidence and independent acceptance.

The **real Playbook Mission 001** remains a subsequent, separately authorized action: the source's `FORWARD_EXECUTION_NOT_AUTHORIZED` stop has not been changed. Do not certify MB-03 or Mission 001 from this offline evidence.

**No GitHub merge, cloud IAM change, new managed folder, secret-version issuance, reservation claim, remote worker execution, Cloud Run job replacement, protected rehearsal or production deployment was performed by these tests.**

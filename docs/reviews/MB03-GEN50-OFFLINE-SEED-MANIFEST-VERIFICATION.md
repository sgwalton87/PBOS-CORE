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

## Read-only provider parity and targeted tests

**Operator evidence only; no independent security acceptance, staging change, or mission execution.** Rechecked using authenticated, read-only `gcloud` reads from the authorized Mac against the current protected rehearsal job and storage IAM policies. Hashes below use UTF-8 JSON with recursively sorted keys and compact separators. Treat all provider generation numbers and etags as **point-in-time**, not standing CAS permission.

- **Live rehearsal:** `pbos-mb03-playbook-rehearsal` UID `485557e6-0c7a-4bfa-9a7c-178a996e7b38`, generation **25**, recorded executions **22**, still scoped to prior attempt `9397d8a8-a7d8-4274-a72b-7f7490fb2543`. Both mission and rehearsal execution flags remain **false**.
- **Live rehearsal job template SHA-256:** `3110744a296d318118c31c102173b2398f550506663e9f77b5a5d04588b76ff4`.
- **Offline candidate job template SHA-256:** `e7a4b8386f0627f34f6ad603509679f461801aedf8c1510ece9ab0743acc97a5`. Created in memory from the authenticated live template, changing **exactly five allowed fields**: `PBOS_REHEARSAL_STORAGE_ID`, `PBOS_STATE_NAMESPACE`, `PBOS_REHEARSAL_STATE_SHA256`, and the `execution-state` / `evidence-state` FUSE mount `only-dir` options. All other template fields, workload service account, controller image and both disabled execution flags were preserved.
- **Rehearsal IAM:** live etag `CBY=`, canonical current SHA-256 `9e7893e108ac08cce6494fae6decb915ba117f67b1ffb5607d7900e88757e44b`. Reconstructed the exact reviewed **remove-old/add-new** IAM binding plan in memory and obtained candidate SHA-256 `172cd3a55810e4774b31325dcf30a952a9a4e3bd6805e706ee5438cff80201ff`, matching the tracked review-only IAM delta's candidate hash.
- **Journal IAM:** live etag `CBY=`, canonical current SHA-256 `ca1ed575145669bdda555e13ff0660933f3f58fd631be4df8a331bf32f0a23c3`. The reviewed **remove-old/add-new** candidate SHA-256 `099a9217d7dc06b7d588935e70df8903a27dd6122c234400563c84a43018ee0f` also reproduced exactly against the latest live policy. Three intended scoped writer binding transitions were matched; all other bucket IAM bindings were preserved in the in-memory proposals. Managed-folder access remains a separately controlled step.
- **Targeted source tests:** on pinned Core commit `cafa7f12ad00f8e8bd9bd4bf07854a8fdf6bd8f4`, `python3 -m unittest discover` passed **33** storage-access, **38** rehearsal-manifest, **1** fixture-slot, and **42** rehearsal-gate tests: **114/114 passed**. No live protected job, worker, cloud mutation, or GitHub PR publication was invoked by these test runs.

The direct in-place replacement of IAM condition strings produces different **serialization hashes** from the reviewed remove-old/add-new policy transformation because binding-list order is part of the hashed JSON. The authoritative reviewed candidate digests are the remove-old/add-new values above, independently reproduced by applying the tracked plan to the live policies; no hash conflict remains.

**Still blocked before staging rebind:** independently accept these exact proposed job/IAM/managed-folder bytes and verified disposable state, obtain a separately scoped Executive Director decision, refresh provider generations/etags and fail closed on drift. The synthetic seed remains private on the Mac and is not staged in cloud storage.

**Still blocked before dispatch:** fresh signer/custodian authorization, short-lived credentials, new nonce and fenced lease, unused journal reservation, executed-worker and three-response proof, and separate exact-attempt executive dispatch authorization. Neither preparation review nor green tests authorizes these actions. Mission 001's real forward guard remains unchanged.

## Corrected six-field authority binding (supersedes five-field preview)

Read-only comparison of the authenticated live Cloud Run rehearsal job, the locally verified 669-byte disposable seed, and the source-rendered private manifest found an omission in the earlier five-field preview: `PBOS_DISPOSABLE_AUTHORITY_ID` would have remained bound to the historical attempt, not the new seed. That preview must **not** be used for staging rebind.

The already verified private rehearsal manifest matches the new seed's disposable authority. Exactly six differences from the current job were observed: four environment values (`PBOS_DISPOSABLE_AUTHORITY_ID`, `PBOS_REHEARSAL_STORAGE_ID`, `PBOS_STATE_NAMESPACE`, `PBOS_REHEARSAL_STATE_SHA256`) and two FUSE mount paths (`execution-state`, `evidence-state`). Controller image, service account, commands, other env values, and other volumes are unchanged.

- Verified private manifest SHA-256: `8afe4782c579a52525afd5e6d9f9f35a3194abba49b402ddfd761057d095298b`.
- Corrected candidate full job spec canonical JSON SHA-256: `58407e7e508025e75d52375a1f68fb5532f5e0061b48fbd9b49cd8ec593ce592`.
- Corrected candidate job template canonical JSON SHA-256: `3d209f5dc0ee25578917b0f35a8b301c3d3fac79043622a0207cb3a98f826ed0`.
- Superseded five-field full-spec hash: `005dd1e17e0645374b56a6984c46813ccbdb169a0f6848edca5c465f46d584c4`; superseded five-field template hash: `e7a4b8386f0627f34f6ad603509679f461801aedf8c1510ece9ab0743acc97a5`.

The disposable authority identifier and full private manifest remain on the operator Mac and are not committed. Earlier secret-version references were used for structural verification only; separately approved fresh signer/custodian, protected credential references, Neon role, job/IAM/folder rebind, and exact-attempt execution authority are not established. Both execution flags remain false. **No Cloud Run, IAM, folder, seed, lease, journal, Genesis or production mutation occurred.**

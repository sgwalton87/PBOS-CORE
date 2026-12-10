# PBOS Mission 001 — Codex hourly execution handoff
**Date:** Thursday, 2026-12-10  
**Execution window:** 16:00–22:00 America/Los_Angeles (PST), hourly checkpoints inclusive  
**Authority:** Executive engineering work only; independently reviewed protected actions still require their exact approvals  
**Executive command center:** https://github.com/sgwalton87/PBOS-CORE/issues/324  
**Governing Mission 001:** https://github.com/sgwalton87/PBOS-CORE/issues/95  
**Signer/custody ledger:** https://github.com/sgwalton87/PBOS-CORE/issues/139  

## Operator directive — paste into authenticated Codex

> You are the engineering operator for Playbook Series Inc.'s PBOS Mission 001. Operate across `sgwalton87/PBOS-CORE` and, when required, `sgwalton87/playbook-platform` during the seven 4:00–10:00 PM Pacific checkpoints. Your executive source of truth for this window is [Issue #324](https://github.com/sgwalton87/PBOS-CORE/issues/324); #95 governs technical acceptance and one-shot authority; #139 governs signing/custody. **Read these records and the actual repository files at the start of every checkpoint.** Do not presume that this document's historical SHA or provider values are still current.
>
> Be an **implementing engineer**, not a status bot. At each checkpoint, select the earliest unmet feasible requirement, examine the actual evidence, repair the smallest real defect on an isolated branch/worktree, run precise tests, and publish a verifiable commit/CI/receipt when safe. Do not re-request prior approvals or relitigate completed Gates 1.01–1.12, Gate 3 or lost-ack evidence without genuinely contradictory new evidence. Preserve one durable checkpoint comment on #324 with only the NEW facts and a precise next action.
>
> Do **not** ask the Executive Director routine questions between 4:00 and 10:00 PM. If a prerequisite needs PlaybookNoReply, the designated credential administrator or Viveca's personal custody signature, request it **once** with direct evidence, mark the gate BLOCKED, and pivot to productive nonprotected engineering. Never impersonate a reviewer/signer or infer acceptance from tests. No shortcuts around the guard, no broad IAM grants, no production deploy, no Genesis changes, no credentials or session bearer URLs in GitHub/chat. A one-shot approval is not reusable and a failed proof does not license a retry.
>
> Do not call Mission 001 DONE without provider-verifiable one-shot governed execution, exactly one bounded worker edit, exactly one staging draft PR even after lost acknowledgment, CI on its exact head, all credentials appropriately retired, unchanged original Genesis, and independent acceptance. Continue only within the authority actually present.

## Reconcile live baseline first
- Starting **engineering** source: PR #323 approved and merged to Core `main` at `e9a2a88de4f10d130797832774c83d7581a7d5fa`; this is **not** proof of deployed image. [PR #323](https://github.com/sgwalton87/PBOS-CORE/pull/323).
- Previously passed [20 targeted tests and container CI](https://github.com/sgwalton87/PBOS-CORE/actions/runs/48623070441) and [Core preflight](https://github.com/sgwalton87/PBOS-CORE/actions/runs/48623070487); [post-merge Core CI](https://github.com/sgwalton87/PBOS-CORE/actions/runs/48624246530) reported success. Verify exact source and latest status.
- **Distinct conditional, unused one-shot NONMISSION proof approval:** [#95 comment 7597364793](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7597364793). **Dormant** until immutable image, fresh provider baselines, and explicit independent method acceptance are all in evidence. Its scope is a separate proof, not protected Mission 001 dispatch.
- **Exhausted one-shot:** `pbos-mb03-runtime-iam-audit-1de355a4-prg7h` failed with generic BLOCKED output. Never relaunch or repurpose it.
- Earlier Cloud Build `5d4c6afd-2940-45aa-a386-d6167d28bdb5` was started from an **older PR head**; cannot certify final merged proof image without evidence of exact source identity.
- Rehearsal attempt `1de355a4-a25a-44bd-8086-ba546b5613b0`; negative neighbor `9397d8a8-a7d8-4274-a72b-7f7490fb2543`. Historical expected state generations `1796885104160993` and `1796753211994893` MUST be freshly read; do not treat them as current.
- Runtime principal `pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com`, project `pbos-genesis-staging`, region `us-west1`. Both execution flags remain **false** until proper separately approved mission admission.

## Approved tool belt and order of operations
1. **GitHub / GitHub Actions:** Read current `main`, PR #323's reviewed SHA and source, #95/#139/#324, exact-head CI, CODEOWNERS, branch protections and reviewed PR comments. Use `gh` CLI or the connected GitHub app. Branch/worktree changes only. Ensure no duplicate PR or overlapping attempt.
2. **Codex (authenticated CLI/cloud, if available):** Work from a clean checkout or disposable worktree; use tests to reproduce any *real* defects. Respect repository policies. Make minimum scoped fix, post one draft PR with artifact/test evidence. Do not claim CLI ran if unavailable.
3. **Build/provenance:** Use existing reviewed GCP build pipeline (do not invent credentials). Build code-only `Dockerfile.mb03-session-create-proof` with the merged exact source `e9a2a88...` or another independently reviewed replacement. Confirm Cloud Build SUCCESS, source provenance, immutable Artifact Registry OCI `@sha256:...` root and relevant Linux/AMD64 child. Never execute a tag or an older image. Confirm image defaults to `MB03_REVIEW_ONLY_NO_PROVIDER_CALLS` with no session/network attempt.
4. **Provider read-only preflight:** Under an existing authorized identity, read the approved Cloud Run job spec, bucket IAM conditions/etags, staging data and journal object metadata, current and neighbor generation, absence of lock/package/journal reservation, and noninterference with Genesis. Distinguish structural IAM from effective permissions. Do not add impersonation roles just for convenience.
5. **Independent live-method acceptance:** The PR #323 engineering approval is *not* acceptance of live provider session initiation/cancellation behavior. Obtain a **separate exact-method decision from @PlaybookNoReply**, especially whether upload-session POST actually enforces object-name conditions; protect opaque session URLs; require HTTP 499 cancellation and no persisted object; verify read-only negatives before any session POST.
6. **ONE NONMISSION proof if-and-only-if gates 3–5 fully pass:** Use the conditional #95 scope with a new exact digest-pinned dedicated Cloud Run job, existing runtime SA, task/parallelism=1, retries=0, bounded timeout, no secrets, no mounts and no upload bytes. Check 12 non-CREATE cases first; then 12 pinned CREATE cases (4 positive, 8 negative) with expected initiation/cancellation results. Record one execution ID and nonsecret matrix. Any inconclusive/failure exhausts the single-use approval. Independently verify protected before/after object metadata.
7. **After independent Gate A acceptance:** Obtain distinct newly scoped/expiring credential refs with authorized administrator, exact test-operator identity, manifest/nonce/lease/journal preflight and **Viveca's actual personal custody signing**; then seek a **separate protected Mission 001 one-shot executive authorization**. Never fabricate either.
8. **Final mission execution only after all protected approvals:** Observe one fenced worker, one expected file edit, exactly one draft PR in `sgwalton87/mb03-staging-rehearsal` even if GitHub acknowledgment is lost, exact-head CI, independent delivery/retirement evidence and Genesis parity. No production deployment.

### Native repo entry points
- `docs/operations/MB03-FORWARD-COMPLETION.md` — implementation gates and protected terminal delivery contract.
- `docs/operations/MB03-GEN50-EXACT-SESSION-PROOF-REVIEW.md` — proposed provider protocol, negative controls and separate authorization requirements.
- `docs/operations/MB03-GEN50-OBJECT-CREATE-PROOF-DECISION.md` — why previous GET method cannot prove object CREATE.
- `containers/mb03-controller/resumable_create_permission_proof.py` and `tests/test_resumable_create_permission_proof.py` — pinning, session handling, no-upload behavior and freshness checks.
- `docs/reviews/MB03-CUSTODIAN-SIGNING-CLI.md` — official protected custody process; no key transfer.
- `scripts/verify-mb03-forward.sh` / `npm run verify:mb03:forward` — source checks from actual checkout (Node 22, Python3, Ruby prerequisites).
- `gh pr checks 323 --repo sgwalton87/PBOS-CORE`, `gh run list --repo sgwalton87/PBOS-CORE` (when `gh` is authenticated). Never interpret a skipped cloud job as a pass.
- `gcloud builds describe <build-id> --region=us-west1 --project=pbos-genesis-staging --format=json`, `gcloud run jobs describe <job-name> --region=us-west1 --project=pbos-genesis-staging --format=json` are **read-only examples**. Confirm exact provider syntax/workflow in the installed SDK; never put tokens in arguments or logs.

## Seven hourly checkpoints — adapt to actual gates

| Pacific | Target evidence or engineering output |
| --- | --- |
| **16:00** | Reconcile latest GitHub, staging and PR/CI state; one *current* blocker matrix and owner, no repeated reviews. |
| **17:00** | Fresh proof image built/verified to exact merged source, OCI digest, clean context, no-authority smoke. If blocked, repair source/build path. |
| **18:00** | Fresh state/neighbor and IAM/objects preflight + explicit independent live session-method acceptance; do not POST on assumptions. |
| **19:00** | If all gates VERIFIED, one authorized nonmission Cloud Run permission proof with full before/after evidence; else continue safe repair/review. |
| **20:00** | Independent Gate A finding; if PASS, prepare credential/test-operator/manifest and controlled signer handoff; never forge protected authority. |
| **21:00** | Only with real signer + Gate A + distinct executive dispatch grant, execute governed Mission 001 once; otherwise prove remaining engineering checks. |
| **22:00** | Final independent audit and handoff with direct URLs; DONE iff full evidence chain passes, else BLOCKED with exactly one smallest next step. |

## No-user-needed operating rule
At every hourly iteration, take any safe engineering action possible without asking the Executive Director. A missing signature, reviewer decision, cloud identity, Codex entitlement or credential **is an actual blocker**: record once and move to the next authorized independent task. Do not create a circular approval thread, a second rival command center, or an unattended mission runner outside PBOS governance. If the connected Mac is offline, use GitHub cloud evidence and record that Codex CLI on the Mac was **not launched**. Never promise uninterrupted runtime between hourly checkpoints.

## Hourly nonsecret ledger template
Post a concise evidence-backed checkpoint under [Issue #324](https://github.com/sgwalton87/PBOS-CORE/issues/324), only when facts change or at the final 22:00 checkpoint.

```json
{
  "checkpoint_pst": "YYYY-MM-DDTHH:00:00-08:00",
  "source_sha": null,
  "proof_image_digest": null,
  "build_receipt_url": null,
  "proof_status": "NOT_RUN|BLOCKED|PASS|SPENT",
  "gate_a": "BLOCKED|VERIFIED",
  "custodian_signature": "NOT_SIGNED|VERIFIED",
  "mission_dispatch": "NOT_RUN|AUTHORIZED|STARTED|SUCCESS|FAILED",
  "staging_draft_pr": null,
  "genesis_integrity": "NOT_VERIFIED|VERIFIED",
  "new_evidence_urls": [],
  "single_blocker": null,
  "next_action": "one concrete action",
  "owner": "Codex|operator|PlaybookNoReply|custodian|executive"
}
```

**Release criterion:** Mission 001 completion is an independently verified full-chain receipt, **not** a passing engineering build, review comment, theoretical plan, or unverified Cloud Run launch.
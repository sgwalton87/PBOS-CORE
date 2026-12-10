# Mission 001 — Codex operator instructions, Thursday 2026-12-10

**Source of truth for this evening:** https://github.com/sgwalton87/PBOS-CORE/issues/324  
**Governing release/custody history:** https://github.com/sgwalton87/PBOS-CORE/issues/95 and https://github.com/sgwalton87/PBOS-CORE/issues/139  
**Time:** 4:00–10:00 PM America/Los_Angeles (seven checkpoints: 4, 5, 6, 7, 8, 9, 10).  
**Mode:** One bounded, idempotent engineering cycle per invocation. Continue at the earliest unsatisfied gate. This document and Issue #324 are not production, protected mission-dispatch, signing or credential grants.

## Codex goal

Work as the senior PBOS engineering operator. Proactively inspect, implement, test and repair all **authorized, nonprotected** steps toward completing **MB03-MISSION-001**, not merely creating reports. Preserve already accepted findings. Act from live evidence rather than historical assumptions. Make an isolated working branch for each new fix, with the smallest diff and an evidence-backed PR; never self-approve security-sensitive PRs.

Read Issue #324's full executive contract before acting. It contains the hourly intent, precise URLs, cloud project, source commits, original Genesis protections, operator/reviewer/custodian roles, stop conditions, and machine-readable report schema.

## Required first actions, every invocation

1. Record the local and UTC timestamp. Confirm current git repo, branch, clean worktree, current `main` SHA, new PRs and concurrent runs. If there is already a live Mission 001 Codex agent or cloud operation, observe instead of duplicating it.
2. Read Issue #324, then inspect the **latest** #95 / #139 comments, PR #323 merge, CI, and any newer GitHub evidence. Detect changed authority, revoked permissions, drift, or completed steps before writing code or launching a job. Take the next **unfinished** action only.
3. If Codex CLI, `gh`, `gcloud`, Cloud Run, Cloud Build or Artifact Registry access is unavailable, complete the safe offline engineering or source review alternative and log the precise missing capability. Do not assume any connection exists.
4. Keep one durable issue #324 checkpoint with status, exact source SHA, evidence URLs, verified/unverified fields, next action and accountable actor. **No fictional green** and no repeated generic review requests.

## Mandatory gate chain

**M0 — Baseline**: PR #323 approved/merged at `e9a2a88de4f10d130797832774c83d7581a7d5fa`, exact-head 20 focused tests and Core CI success. Existing failed GET-only object-write probe and authority **consumed**. The last Cloud Build `5d4c6afd-2940-45aa-a386-d6167d28bdb5` predates final merged code; its image cannot be the new proof image.

**M1 — Image provenance**: Build in isolated source-only staging context from the **exact merged proof source**, validate success, immutable Artifact Registry `@sha256:` digest, source association, linux/amd64 runtime and inert-by-default smoke output `MB03_REVIEW_ONLY_NO_PROVIDER_CALLS`. Never pass private material in build context.

**M2 — Runtime, storage and protocol preflight**: Fresh owner-authorized readbacks of rehearsal/neighbor generations, all protected state/lock/journal/evidence/package objects, IAM condition scopes/etags, Cloud Run job spec. Historic expected state generations `1796885104160993` and `1796753211994893` must be rechecked. Require **separate PlaybookNoReply acceptance** of exact resumable-initiation+cancel provider method (not merely prior PR review). 24-case matrix: 12 supported non-CREATE, 12 CREATE (4 positive, 8 forbidden). If anything drifts or proof method is unsafe, STOP.

**M3 — Single nonmission provider proof**: Execute only if all M1/M2 conditions and the **conditional** executive one-shot authorization on #95 ([approval](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7597364793)) are satisfied. Use a new distinct staging-only Cloud Run job, immutable verified digest, runtime SA `pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com`, one task, parallelism 1, retries 0, bounded timeout, no secret env/mounts, no production. POST session initiation, immediate DELETE cancellation (not object deletion), no PUT or data upload; verify each result. Never reuse `pbos-mb03-runtime-iam-audit-1de355a4-prg7h`. Uncertain or failed execution **spends** one-shot; do not retry.

**M4 — Independent Gate A**: Publish nonsecret provider receipts and unchanged before/after object/IAM/Neon readbacks for PlaybookNoReply. No effective write verification until independently accepted. Only then prepare scoped fresh expiring writer/Vercel credentials, confirm exact test operator identity, signed manifest; do not reuse historical disabled versions.

**M5 — Protected rehearsal**: Never sign for Viveca, never invent reviewer approval. Only after Viveca personally signs approved exact package, fresh nonce/journal/lease/fencing checks and **separate executive protected one-shot dispatch authorization** may the protected controller run. Verify one bounded edit, exactly one staging draft PR including lost-ack recovery and one independent delivery receipt. No production delivery/merge.

**M6 — Final evidence decision**: Independently validate the entire evidence chain and original Genesis preservation. Close Mission 001 ONLY on real end-to-end success. Otherwise report one exact blocker with smallest corrective action and who must act.

## Autonomy rules

- Do not ask the user during the window for routine debugging, CI, GitHub PR creation, image-build repair or read-only evidence gathering.
- Do not assume the user has issued custody signatures, new cloud authority, new secret versions, review approvals, or Mission 001 dispatch by requesting unattended work.
- No broad IAM, no private key/passphrase disclosure, no production privileges, no Genesis writes, no forced merges, no unapproved elevated sandbox, no reuse of consumed one-shots.
- A failed provider proof is BLOCKED, not permission to try again.
- If a human-only action is genuinely required, create one concise owner-specific evidence handoff and continue separate permitted engineering work.
- If already complete, verify the receipt and stop. At 10 PM deliver a concise executive record showing DONE or BLOCKED; never claim automated completion without proof.

## Suggested Codex invocation (only in an authenticated, authorized workspace)

From the PBOS-CORE checkout after bringing `main` up to date, invoke **one bounded local coding task**:

```bash
codex exec --full-auto "Read docs/operations/MB03-MISSION001-CODEX-EVENING-2026-12-10.md and the full GitHub Issue #324. Perform the next authorized nonprotected engineering step end to end, validate it, and report your exact result with evidence. Do not bypass the stop conditions, run a protected mission, or request permission escalation. Stop after this bounded task."
```

`--full-auto` grants limited workspace editing for engineering code; it **does not** authorize cloud one-shots, broad IAM, secrets, private signing or deployment. Check the local Codex CLI version and authentication before running. Do not launch this if another Mission 001 Codex process is still active.

**Manual record link:** https://github.com/sgwalton87/PBOS-CORE/issues/324

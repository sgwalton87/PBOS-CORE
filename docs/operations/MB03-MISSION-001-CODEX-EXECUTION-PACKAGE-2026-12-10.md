# PBOS | Mission 001 — Executive Codex Execution Package
**Control ID:** MB03-M001-CODEX-SPRINT-2026-12-10  
**Window:** Thursday, December 10, 2026, 4:00 PM–10:00 PM Pacific (America/Los_Angeles)  
**Review cadence:** Hourly at 4, 5, 6, 7, 8, 9, and 10 PM (seven bounded iterations)  
**Owner:** Executive Director, Playbook Series Inc.  
**Engineering:** Codex / PBOS operator, with connected GitHub and permitted staging tools  
**Independent reviewer:** PlaybookNoReply  
**Protected Ed25519 custodian:** Viveca Walton  
**Source repositories:** [PBOS-CORE](https://github.com/sgwalton87/PBOS-CORE) and [playbook-platform](https://github.com/sgwalton87/playbook-platform)  
**Governing issue:** [PBOS-CORE #95](https://github.com/sgwalton87/PBOS-CORE/issues/95); signer/custody [#139](https://github.com/sgwalton87/PBOS-CORE/issues/139)

> **This is an operational command package, not a new constitutional specification or a mission execution grant.** The controlling authority is the actual signed/approved receipt and protected system configuration, not instructions in this Markdown file. Keep all original Genesis and historical evidence immutable.

## 1. Executive objective and finish line

Use the seven hourly iterations to make the **maximum verified, authorized progress toward the full governed Mission 001 rehearsal**. Prioritize executable integration and provider evidence over repeated reviews, commentary, new abstractions, or new PRs.

**Success requires real evidence, not passing unit tests alone:**
1. Merged-source, reproducible image built and authenticated by immutable OCI digest.
2. Cloud Run nonmission IAM session proof performed **once** under the exact staging runtime identity, only after all its distinct authorization preconditions are independently verified; 24/24 case results and pre/post protected-state reconciliation accepted.
3. Gate A satisfied with fresh scoped execution credentials, exact test-operator identity, approved manifest, custodian signature, nonce/replay denial, lease fencing, atomic journal reservation safeguards, and independent reviewer acceptance.
4. Separately authorized one-shot governed Mission 001 execution; verified real worker performs reviewed bounded edit, publishes **exactly one draft PR**, survives lost-acknowledgement recovery without duplicates, produces an authenticated independent receipt and preserves original Genesis.
5. Independently accepted final Mission 001/MB-03 status in #95, with concrete traceable links.

**Never mark a phase COMPLETE without the actual receipt.** Engineering approval, image build success and a nominally Ready Cloud Run job are different milestones.

## 2. Frozen starting evidence — reconcile before acting

Snapshot prepared December 10, 2026; it can become stale. At **each** hourly iteration, inspect the latest state first.

| Item | Verified at package preparation | Implication |
|---|---|---|
| Engineering PRs [#320](https://github.com/sgwalton87/PBOS-CORE/pull/320), [#321](https://github.com/sgwalton87/PBOS-CORE/pull/321), [#322](https://github.com/sgwalton87/PBOS-CORE/pull/322), [#323](https://github.com/sgwalton87/PBOS-CORE/pull/323) | Merged | Do not reopen/rebuild accepted work without new contradictory evidence. |
| **Approved/reviewed PR #323 head** | \`65aa5cda71f704098a3382131ca48b5396fef5eb\` | Formal PlaybookNoReply engineering approval covers this reviewed revision. |
| **Merged Core source** | \`e9a2a88de4f10d130797832774c83d7581a7d5fa\` | Fresh staging image must prove origin from this exact integrated source tree. |
| PR #323 exact-head tests | 20 focused tests passed: [nonexecuting CI](https://github.com/sgwalton87/PBOS-CORE/actions/runs/48623070441), [Core CI](https://github.com/sgwalton87/PBOS-CORE/actions/runs/48623070487) | Development proof, not real effective GCS permission proof. |
| Post-merge Core CI | [Run 48624246530](https://github.com/sgwalton87/PBOS-CORE/actions/runs/48624246530) SUCCESS | No need to recheck historical test suite unless changes are made. |
| Old GET-only provider probe | [Ran once and failed](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7596450260) | **Consumed. Never rerun/reuse** the old execution or its authorization. |
| Earlier session-image build | Cloud Build \`5d4c6afd-2940-45aa-a386-d6167d28bdb5\`, submitted before final approved source | Even SUCCESS here is **not** a digest/provenance attestation for the final merged source. Build/pin the correct image. |
| Independent approval | PlaybookNoReply approved PR #323 for **engineering integration**, not live provider execution | A **separate provider protocol acceptance** is required before executing the probe. |
| Executive direction | [Conditional distinct one-shot nonmission authorization #95](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7597364793) | Dormant unless exact prerequisites pass. Not mission execution authority. |
| Rehearsal attempt | \`1de355a4-a25a-44bd-8086-ba546b5613b0\` | Never substitute another attempt without fresh review. |
| Neighbor negative control | \`9397d8a8-a7d8-4274-a72b-7f7490fb2543\` | Must remain denied and unmodified. |
| Staging project / region | \`pbos-genesis-staging\` / \`us-west1\` | No production work. |
| Runtime service account | \`pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com\` | No impersonation grant expansion. |
| Previously observed state generations | Attempt \`1796885104160993\`; neighbor \`1796753211994893\` | **Historical only. Re-read immediately before any session proof** and fail closed on drift. |
| Local Mac | Desktop Commander last observed **offline**, prior severe disk pressure | Do not assume a live terminal. Use connected GitHub/cloud tools when available; never delete personal data or Genesis. |

Baseline docs: [runbook](https://github.com/sgwalton87/PBOS-CORE/blob/e9a2a88de4f10d130797832774c83d7581a7d5fa/docs/operations/MB03-GEN50-EXACT-SESSION-PROOF-REVIEW.md), [verified source](https://github.com/sgwalton87/PBOS-CORE/blob/e9a2a88de4f10d130797832774c83d7581a7d5fa/containers/mb03-controller/resumable_create_permission_proof.py), [signer requirements](https://github.com/sgwalton87/PBOS-CORE/issues/139), [final engineering review](https://github.com/sgwalton87/PBOS-CORE/pull/323).

## 3. Decision rights and nondelegable controls

**May execute without further owner input:** read-only GitHub/GCP/GCS/Cloud Run metadata; code and test diagnosis; clean source-only build preparation; isolated offline tests; review-only architecture/security assessment; feature-branch commits; non-executing CI; evidence reconciliation and durable nonsecret progress reporting; narrowly scoped cleanup only if explicitly within an existing authorization.

**Conditional, not automatically authorized:** cloud image publication, new Cloud Run job creation and the **single nonmission session proof** must satisfy the distinct exact-source/digest, provider-baseline, review and restricted-job preconditions of [#95 authorization](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7597364793). Verify evidence at point of action. If any missing, do not dispatch and do not infer approval.

**Never infer from this package:** authority to issue or reveal secrets, use a private signing key, impersonate the signing custodian, expand IAM, switch execution flags, reuse expired credentials, create protected mission state/lock/journal/package during a test, claim/consume an approval nonce, activate a lease, run the protected rehearsal, auto-merge a draft PR, modify original Genesis, or deploy production. These require their separate **actual** protected authorization and independent acceptance. Custodian must personally perform required cryptographic signing; Codex cannot replace that.

**No hour is a blanket permission grant.** If a human-only gate remains at 10 PM, produce precise BLOCKED evidence and stop there; do not fabricate a pass or demand repeated public acknowledgments.

## 4. Seven-hour execution schedule

Use the **earliest unsatisfied dependency** each hour. If an item is already verified, skip directly to its successor. Every iteration produces a small, durable checkpoint; do not rerun a consumed one-shot or repeat completed reviews.

| Time PT | Primary output | Exact acceptance criterion | Autonomous fallback if blocked |
|---|---|---|---|
| **4 PM — Reconcile** | Exact state/authority baseline | Verify Core and target repo refs, #95/#139 latest, PR #323 merge/CI, staging runtime identity, old-proof consumed and new proof not already used. Record SHA + evidence URLs. | Read-only reconciliation; diagnose remote device/cloud connectivity without altering protected services. |
| **5 PM — Build** | Verified current-source staging container | Construct **code-only** build input from merged \`e9a2a88...\`; inspect included files; successful GCP build; verify OCI root and platform digest, Artifact Registry readback and source provenance. No floating tags as proof. | If build access unavailable, produce reproducible build manifest / exact command and document why no digest exists. |
| **6 PM — Preflight** | Frozen, fresh evidence bundle | Recheck state + neighbor generations, lock/evidence/journal/package absence, IAM policies/etags, allowed/forbidden cases and Cloud Run job identity. No drift and no unexpected grants. | Investigate real drift, create a minimum fix in an isolated branch; do not broaden IAM. |
| **7 PM — Independent protocol gate** | Formal method determination and disabled job candidate | PlaybookNoReply separately accepts or rejects live resumable-session proof semantics; exact immutable image and reviewed Cloud Run job spec satisfy tasks=1, parallelism=1, retries=0, bounded timeout, no secret/env/mount, staging principal. | Record discrete REVIEW PENDING/BLOCKED with precise proof obligation. Work on offline method tests, not another generic request. |
| **8 PM — One-shot nonmission proof** | Actual provider permission receipt **only if every condition passes** | One permitted execution, 12 supported read/delete checks; 4 allowed CREATE session-start/verified cancellation cases; 8 denied cases; complete nonsecret 24-case record, before/after object/etags unchanged. No upload PUT, no protected create, no retries. | If any prerequisite or response fails, fail closed. Never re-run. Diagnose and document the smallest legitimate engineering correction. |
| **9 PM — Gate A closure** | Independent Gate A matrix and execution readiness | Independent reviewer accepts real provider proof; current expiring writer/Vercel credential scope, test-operator ID, exact signed manifest, nonce/lease/journal fencing and Viveca's actual protected signature each VERIFIED with current receipts. | Prepare safe nonexecuting manifest and test coverage; expose nondelegable signer/credential item once, without pretending it is done. |
| **10 PM — Mission decision / executive report** | Either independently accepted Mission 001 receipt or stop-point report | If **all** required separate mission authorization and protected gates exist, the authorized operator can run the **one** governed rehearsal and prove one bounded edit, one draft PR, lost-ack recovery, immutable receipt, Genesis preservation. Otherwise explicitly NOT RUN with reason and owners. | Publish concise finished/pending/blocked matrix and exact restart point, with all source links. Stop scheduled work after the window. |

Hourly schedules represent **seven bounded checkpoints, not continuous guaranteed Codex execution**. An hourly ChatGPT scheduled task can inspect connected systems and perform permitted operations, but it is not itself a Codex CLI runner. If Codex CLI or its authorized computer is offline, do not claim that a terminal agent was started.

## 5. Mandatory technical verification matrix

### 5.1 Source → image chain
- Compare local source ref, remote Core main tree and reviewed/merged integration SHA. Do not rebuild the earlier \`5d4c6afd...\` input as a shortcut.
- Source-only build context must exclude local dotfiles, .env, creds, keys, Genesis original data and production config. Review Dockerfile, copied files, .dockerignore and build config; record an auditable manifest.
- Use existing authenticated Google Cloud Build and Artifact Registry tools. Confirm Build SUCCESS, source SHA/digest, OCI manifest (root+linux/amd64 child), immutable \`@sha256\` URL. GCP project must remain staging. Record direct provider URL and time.
- Never claim build SUCCESS on submitted/queued status.

### 5.2 Distinct cloud-storage proof
- Code contract: \`containers/mb03-controller/resumable_create_permission_proof.py\`, exact merged source. Default is nonexecuting. Required identity and exact attempt/neighbor arguments.
- Canonical 24 cases: 12 non-CREATE permission checks; 12 CREATE cases, **4 expected allow and 8 expected deny**.
- Under exact runtime principal, read supported GET/DELETE permissions first; validate current state object identity and generation. Fresh **neighbor** state metadata must be checked independently by the authorized owner context, before execution.
- START sessions only on the reviewed exact object paths, verify complete session URL object/bucket/host/capability binding and immediately CANCEL each accepted session. Successful initiation alone does not prove the full object-write lifecycle.
- Denied cases must be actual denials, not 400/404/412/inconclusive; any unexpected session or unconfirmed cancellation is a security incident, aborts the proof, and consumes the one-shot permission.
- No session URL or auth token may enter GitHub comments, workflow logs or command transcripts. Use nonsecret case verdicts and provider execution ID only.
- External readbacks after execution must confirm no object content, lease, journal, state generation, security policy or neighbor was modified.
- Independent reviewer must decide whether provider behavior is sufficient for exact-path permission acceptance. If not, keep Gate A BLOCKED and propose the smallest separately approved alternative.

### 5.3 Protected Mission 001 (distinct after Gate A)
- Separate signed exact-attempt mission execution authorization; active fresh short-lived credentials, secure key custody and reviewed manifest.
- Mission 001 one-shot protected Cloud Run admission with unchanged fences, replay controls, one successor reservation, one worker permit and no automatic retry.
- Worker performs exactly the allowed bounded one-file edit under the verified response limit. Publication stays draft with exactly one PR even if acknowledgment is lost; no unauthorized merge.
- Verify authenticated independent delivery receipt, historical continuity, original Genesis byte-level preservation and terminal stop state.
- Record mission outcome only when actual provider evidence, GitHub PR and independent verifier agree.

## 6. Tool routing and fallback

| Needed capability | Primary path | Fallback / limitation |
|---|---|---|
| Repo source, commits, PRs, reviews, CI | GitHub app / \`gh\` CLI / GitHub Actions | Connected GitHub app can be used even if local Mac is offline. |
| Coding, regression tests and build prep | Codex CLI/Cloud with PBOS-CORE checked out | Work on a feature branch, no bypass flag; if unavailable, ChatGPT may prepare scoped source patches through authorized GitHub tool. |
| Image build, provenance and deployment readbacks | Authorized \`gcloud\` Cloud Build + Artifact Registry + Cloud Run | Do **not** substitute GitHub CI container build for actual GCP image publication. Mac offline means local \`gcloud\` unavailable via Desktop Commander. |
| Exact cloud IAM and GCS object metadata | Approved staging GCP/GCS identity | No new broad impersonation or permission grants for convenience. |
| Isolated state / leases / journals | Existing scoped Neon/GCS read-only audit | Never query or mutate production or original Genesis to satisfy staging rehearsal. |
| Independent acceptance | GitHub review by PlaybookNoReply with exact SHA | No self-approval, no copy/paste of a hypothetical approval as an actual review. |
| Protected signing | Viveca's established secure local Ed25519 custody workflow | Cannot be performed by Codex or the ChatGPT task. |
| Hourly task orchestration | ChatGPT Scheduled task, 7 exact hourly invocations | This performs work only using tools/environments actually attached to scheduled runs; it cannot guarantee Codex launch. |
| Project-wide command center | Existing PBOS-RCC-001 decision log and #95 | Update only when connected and permitted; #95 remains the authoritative public status thread. |

If running from an approved Codex-capable shell, **read the package first**, then inspect all relevant local repo instructions. Suggested manual kickoff *after Codex access and the computer connection are restored*:

\`\`\`bash
cd "$HOME/PBOS-CORE"
git fetch origin main
git status --short --branch
git rev-parse origin/main
# Open Codex with the repo's checked-out files and the GitHub package URL.
codex
\`\`\`

Do not use \`--dangerously-bypass-approvals-and-sandbox\`, import private credentials into ChatGPT, or start an unattended cloud write through a coding sandbox without the distinct protected controls. For code-only autonomous work, an operator may choose a properly scoped Codex exec/workspace-write mode once the local environment and permissions are verified.

## 7. Codex kickoff prompt — copy verbatim

**MISSION: PBOS MB03-MISSION-001. You are the engineering executor for the 4–10 PM PST seven-hour sprint on 2026-12-10.**

Your single source-of-truth execution package is:
\`https://github.com/sgwalton87/PBOS-CORE/blob/ops/mb03-mission001-codex-20261210/docs/operations/MB03-MISSION-001-CODEX-EXECUTION-PACKAGE-2026-12-10.md\`

1. Read the full package, its cited exact-source files and latest #95/#139 before editing or making cloud calls. Reconcile current commits and runtime state. **Do not start from the old PR #317–#322 checkpoint.**
2. Your first deliverable is a **verified, immutable staging image built from Core merge \`e9a2a88de4f10d130797832774c83d7581a7d5fa\`**, not from the previous PR #323 pre-merge build. Verify image source/digest/manifest. If the environment cannot access Google Cloud, produce the exact safe code-only build manifest and declare BUILD BLOCKED, not DONE.
3. Follow the earliest unresolved dependency in the hourly table. Make tangible safe changes and tests on feature branches only. Each accepted deliverable requires real links/receipts. Preserve accepted Gate 3 and merged PR #323.
4. Gate A session permission proof is a **new, conditional and single-use nonmission approval** in #95. It is **dormant** until independent live-method acceptance, fresh image/digest, live state/neighbor/IAM readbacks, and exact safe job spec all pass. Never reuse the old failed Cloud Run probe.
5. If and only if those prerequisites exist, run the reviewed session-initiate/cancel proof exactly once, under exact staging runtime identity, with no uploads, no protected writes and no retry. Publish sanitized full result and before/after integrity checks. Independent reviewer decides whether the evidence is sufficient.
6. Complete later credential/custodian/admission preparation as allowed, but never sign on Viveca's behalf or dispatch Mission 001 without its **separate actual** authorization. No production deployment, Genesis writes, auto-merge or privilege expansion.
7. At the end of each bounded iteration, record: \`UTC/PST timestamp | source SHA | completed action | test/provider receipt URLs | Gate A verdict | next unresolved dependency | exact owner | stop condition\`. Prefer one canonical checkpoint in #95 or a dedicated nonsecret status artifact; avoid duplicate approval-request commentary.
8. Do not interrupt the Executive Director for routine decisions. If a required human-only approval or key custody step is absent, mark BLOCKED, preserve evidence, and work on the next safe independent engineering task. At 10 PM, report exactly what is done versus blocked; **do not invent success to satisfy the schedule**.

**Definition of DONE:** Real full Mission 001 rehearsal, independent acceptance and one bounded draft PR with no duplicates, original Genesis intact, all protected gates demonstrably fulfilled. Otherwise deliver an evidence-backed partial closeout.

## 8. Hourly evidence / restart template

\`\`\`text
MB03-M001 | 2026-12-10 HH:00 PST
Run type: NONEXECUTING / CONDITIONAL NONMISSION PROOF / PROTECTED MISSION (only if independently authorized)
PBOS-CORE SHA:
Last accepted stage:
Actual work completed:
Code PR / commit:
GitHub Actions CI:
GCP Build ID / immutable OCI digest: VERIFIED / BLOCKED (URL)
Runtime principal + execution ID (nonsecret, if any):
State/neighbor generations + IAM etags:
24-case verdict / method reviewer acceptance:
Genesis/credential/nonce/lease/journal impact:
Current gate: VERIFIED / BLOCKED / NOT TESTED
Exact blocker + accountable actor:
Next earliest authorized action:
User interruption required? NO / NONDELEGABLE (exact reason)
\`\`\`

## 9. Terminal stop conditions

**Immediately stop the affected operation** if: source/image drift, missing independent authorization, stale state generation, unexpected IAM grant/denial, wrong principal, bearer capability leakage, unconfirmed session cancellation, credentials expired, missing custodian signature, journal reservation already present, old nonce/lease reused, unverified provider outcome, cloud execution already consumed, unexpected side effect, production target detected, or original Genesis at risk.

After stopping: preserve **nonsecret** evidence; mark BLOCKED with one precise cause and smallest reviewed repair; do not automatically retry a one-shot. Continue other independent, nonexecuting engineering tasks only.

---
**Maintainer note:** This package belongs on a documentation-only operational branch so it cannot silently alter the source SHA used for image provenance. It is intentionally not itself a merge gate or a license to execute protected operations.

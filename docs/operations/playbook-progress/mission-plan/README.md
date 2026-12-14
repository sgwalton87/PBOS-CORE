# Playbook delivery plan · 43 missions

December 14, 2026 · [Playbook source](https://github.com/sgwalton87/playbook-platform/tree/041ade36b28729f38c1421e3e2caf2a8e949a83e) · [Requirements](https://github.com/sgwalton87/playbook-platform/tree/041ade36b28729f38c1421e3e2caf2a8e949a83e/docs/INTELLIGENCE/PLAYBOOK_TRACEABILITY_MATRIX.md) · [Engineering roadmap](https://github.com/sgwalton87/playbook-platform/tree/041ade36b28729f38c1421e3e2caf2a8e949a83e/docs/INTELLIGENCE/PLAYBOOK_IMPLEMENTATION_ROADMAP.md) · [Machine-readable plan](plan.json) · [Progress](../README.md)

The canonical planner found 43 eligible missions out of 100. These are proposed engineering assignments. Eligibility alone grants no authority to run, merge or deploy. A mission can require several pull requests.

[All 43 planned missions and 57 other backlog entries](../mission-coverage.md) · **Rows 1–9** · [Mission status](first-nine.md) · [Implementation evidence, screenshots and limits](record-evidence.md)

**Start in parallel** with identity, database access parity and the proposal state model. Keep identity changes separate from database changes. Validate the first Scholar session in [#318](https://github.com/sgwalton87/playbook-platform/pull/318) before relying on signed-in tests. Finance unit tests can proceed independently.

**How to read the order** — Each row lists suggested engineering dependencies for the full result. These are planning recommendations. Independent UI or test work can start earlier. Avoid concurrent changes to the same files. Separate work on Journey and the résumé editor from changes to shared Record interfaces until those interfaces are agreed.

**Completion rule** — Link each PR to the canonical ID in plan.json. Require evidence for the route, interface, durable state, permission boundaries, PBOS integration, accessibility, security, desktop and mobile acceptance and independent validation at the same revision. Use isolated accounts for write tests. Keep production publishing separate. Never mark the whole mission complete on the strength of a preview or a single partial release.

**Worker scope** — The local worker ranks supported tasks by this plan and checks open PRs for overlap. The plan does not generate implementations for unsupported work. Changes to authentication, permissions, schemas, messaging, paid data or administration require separate review before release.

## 1. Trust and identity · 9

| Mission | Suggested prerequisites | First change and deliverable | Acceptance evidence |
|---|---|---|---|
| PHASE-01 · 🟡 [Partial work #355](https://github.com/sgwalton87/playbook-platform/pull/355) · Discard stale Record sessions on logout and account changes | Independent | Map sign-in, verification, recovery and logout to the identity checklist. Start with isolated Scholar return login in #318. | A verified session survives reload, logout blocks private routes, expired links fail safely, and every checklist item has evidence. |
| ARCH-10 · 🟡 [Partial work #355](https://github.com/sgwalton87/playbook-platform/pull/355) · Compare owner, unrelated Scholar and mentor access for summaries | Independent | Build an actor and resource access matrix from rolePermissions and database policies. Start with owner, unrelated Scholar and mentor reads. | The same allowed and denied cases agree through the API and direct row-level security checks for reads and writes. |
| ARCH-02 · 🟡 [Partial work #355](https://github.com/sgwalton87/playbook-platform/pull/355) · Restrict Compass and résumé adapter fields | ARCH-10 | Define per-engine field allowlists in scholarApplicationData. Start by removing private fields from a Compass fixture. | Two engines receive only their allowed fields. Revoking a relationship removes access on the next request. |
| CSR-04 · 🟡 [Partial work #355](https://github.com/sgwalton87/playbook-platform/pull/355) · Version the record and retain course source IDs | ARCH-02 | Return a versioned typed Scholar Record from buildScholarRecord. Convert one legacy source first and list remaining adapters. | Empty, partial and full records have stable types and source IDs. Missing fields stay unknown. |
| ARCH-03 · 🟡 [Partial work #355](https://github.com/sgwalton87/playbook-platform/pull/355) · Review, edit and dismiss local summary proposals | Independent | Model proposed, accepted and dismissed suggestions separately from verified facts. Start with a rejected suggestion. | Creating, editing or accepting a suggestion never grants a verification badge or silently changes a record. |
| ARCH-05 · 🟡 [Partial work #355](https://github.com/sgwalton87/playbook-platform/pull/355) · Validate summary corrections on the server | ARCH-10 | Route a profile correction through validated server commands. Derive identity from the session and reject unsafe fields. | Malformed, unauthorized and stale requests leave records unchanged. A valid update survives reload. |
| CSR-05 · 🟡 [Partial work #355](https://github.com/sgwalton87/playbook-platform/pull/355) · Save consent receipts and reject conflicting retries | ARCH-03, ARCH-05 | Define a proposed change with actor, source, consent and idempotency key. Wire the first command to the existing write service. | A repeated command produces one change. Missing consent or a reused key with a different payload is rejected. |
| ARCH-09 · 🟡 [Partial work #355](https://github.com/sgwalton87/playbook-platform/pull/355) · Record claim withdrawals separately from reported verifiers | CSR-05 | Link an evidence claim to its verifier, source, time and status. Add a revocation event without erasing history. | Only authorized issuers can verify. Revocation removes current trust while preserving the audit trail. |
| CSR-06 · 🟡 [Partial work #355](https://github.com/sgwalton87/playbook-platform/pull/355) · Export or remove saved summaries and check link revocation | CSR-04, ARCH-09 | Add correction, export, revocation and deletion controls to the Record. Start by expiring an existing share. | Withdrawn links fail, exports omit other users’ data, and deletion follows approved retention rules. |

## 2. Shared data and decisions · 8

| Mission | Suggested prerequisites | First change and deliverable | Acceptance evidence |
|---|---|---|---|
| ARCH-07 | CSR-04 | Attach source IDs, generation time and engine version to a Compass result, then apply the contract to other outputs. | A displayed result traces to its inputs. Older outputs keep their original version and missing sources are disclosed. |
| ARCH-08 | CSR-05, ARCH-03 | Extend the live recommendation controls with durable decisions, edits and consented requests for help. Start with accept and undo. | Choices survive login, undo restores the prior state, and asking the network shares only the reviewed fields once. |
| SCH-02 | CSR-04 | Map transcript, leadership, service, certificate and badge signals into scholarship matching. Inventory missing schemas first. | A missing grade is unknown, duplicate credentials count once and private signals never appear in another account. |
| SCH-04 | ARCH-07 | Define versioned sponsor rules with deadline zone, renewal, award terms, source and freshness. Start with one sourced example. | Deadline boundaries work across zones. Stale and incomplete offers are flagged and never treated as current. |
| FIN-03 | Independent | Give real currency and reward balances separate types, labels and totals. Start with the store and finance summary. | Changing points never changes a dollar balance. Mixed arithmetic is rejected and both units are announced. |
| FIN-05 | ARCH-10, CSR-06 | Classify sensitive finance fields and add a limited support-sharing preview with expiry and revocation. | Family and mentor sessions see no amounts by default. Scope and expiration are enforced on the server. |
| RES-03 | CSR-04, ARCH-09 | Keep source ID, issuer, date, verification state and outcome when mapping achievements into a résumé. | A revoked certificate loses its verified label everywhere. Distinct achievements with the same title remain separate. |
| REC-02 | CSR-06 | Preview specific evidence references and the recipient before a Scholar consents to share them with a recommender. | A removed reference disappears from the preview. Revocation prevents later reads through the request. |

## 3. Scholar tools · 8

| Mission | Suggested prerequisites | First change and deliverable | Acceptance evidence |
|---|---|---|---|
| CMP-04 | CSR-04, ARCH-02 | Replace page-owned Compass inputs with an authorized Record adapter. Start with courses and goals. | Compass reflects a permitted Record change after refresh. Withheld data is neither exposed nor treated as failure. |
| CMP-05 | CMP-04, ARCH-07 | Show a reason, evidence links, missing inputs, confidence, time and version for each Compass recommendation. | An incomplete profile produces qualified guidance. Every evidence link checks current permission before opening. |
| CMP-06 | CMP-05, ARCH-08 | Wire Compass to accept, dismiss, defer, edit and request help. Preview the recipient and content before sharing. | A deferred item returns when due. Cancelling sends nothing and a repeated submission sends only one request. |
| RES-04 | RES-03, CSR-05 | Connect the live résumé editor to authorized achievements. Preserve manual order and edits and explain why an item was suggested. | Reload restores the draft and order. Hidden items stay out of exports and source records remain unchanged. |
| RES-06 | RES-03, ARCH-03 | Mark generated wording as draft and link claims to source evidence. Start with a proposed bullet containing an unsupported number. | Unverified numbers are excluded. The Scholar can reject wording and no suggestion publishes itself. |
| RES-05 | RES-04, RES-06, CSR-06 | Create an accessible structured résumé and PDF snapshot with an expiring share. Start with keyboard preview and reading order. | The snapshot stays fixed after edits, the PDF reads in order, and expired or revoked links deny access. |
| SCH-05 | SCH-02, SCH-04 | Separate eligibility rules, estimated fit, unanswered questions and optional actions on scholarship cards. | Known disqualification overrides high fit. Unknown inputs prompt clarification without promising eligibility. |
| SCH-06 | SCH-05, CSR-05 | Connect the safety checklist to reporting and personal application outcomes. Start with duplicate-safe suspicious-offer reporting. | A repeated report stays single, other Scholars cannot see it, and submitted, awarded and declined states persist. |

## 4. Mentors and letters · 9

| Mission | Suggested prerequisites | First change and deliverable | Acceptance evidence |
|---|---|---|---|
| MEN-02 | ARCH-10, CSR-04 | Restrict mentor access by active relationship and consent. Start with a permitted goal and a private field. | Unrelated mentors receive no Record. Ended relationships lose access immediately, including through direct links. |
| MEN-05 | MEN-02 | Reconcile trust report schemas and add accessible block and report actions with restricted moderation access. | Blocking prevents contact and matching. A report reaches authorized moderators without disclosing its author to the subject. |
| MEN-03 | MEN-02, MEN-05 | Extend mentor fit with goals, expertise, availability, format, capacity and safety. Explain each match using available signals. | Blocked and full mentors are excluded. Missing availability is visible and explanations match the selected criteria. |
| MEN-04 | MEN-02, MEN-05, CSR-05 | Finish invitation, acceptance, decline and end flows under the existing guardian policy. Start with a declined invitation. | Only the intended recipient can accept. Duplicate acceptance creates one relationship and ending it removes access. |
| MEN-06 | MEN-04, MEN-03 | Replace demonstration connections with authorized relationship data. Show a suitable trusted contact before a new introduction. | A qualified trusted contact ranks first. Blocked or expired contacts never return and empty networks have a safe next step. |
| REC-03 | REC-02, ARCH-10 | Bind a letter request to a verified recommender and restrict private draft edits to its author. Start with link redemption. | Forwarded, expired and reused invitations fail. The requesting Scholar cannot read or edit a private letter. |
| REC-04 | REC-03, CSR-05 | Add accept, decline, reminder preferences, draft, upload and explicit submission states. Validate attachments before access. | Opt-out suppresses reminders. Invalid uploads fail and retrying submit produces a single submission. |
| REC-05 | REC-04, CSR-06 | Freeze the submitted version and record permitted withdrawal, expiry and retention events. Start with revoked access. | Later edits cannot mutate the submitted snapshot. Expired access fails and authorized audit history remains available. |
| REC-06 | REC-05, ARCH-03 | Design optional assisted drafting with disclosure and permitted citations. Start with a local example and no external model calls. | Uncited claims are rejected, revoked evidence is removed, and only the recommender can submit. Keep generation off pending policy approval. |

## 5. Career and finance · 7

| Mission | Suggested prerequisites | First change and deliverable | Acceptance evidence |
|---|---|---|---|
| CAR-03 | ARCH-07, ARCH-09 | Create versioned pathways with skills, source and evidence requirements. Map one custom career without forcing a catalog match. | An older plan retains its original requirements. A custom path never inherits unsupported credentials. |
| CAR-05 | ARCH-03, ARCH-09 | Separate goals and evidence to gather from verified skills on Journey and in downloads. Start with the existing two-career comparison. | Typing a career never verifies a skill. An active credential links to evidence and revocation removes its verified status. |
| CAR-04 | CAR-03, CAR-05, CSR-05 | Preserve the optional comparison and add consented saving, revision history and restore. Begin with an explicit Save action. | Switch, undo and restore work after login. Unsaved edits stay local and a second Scholar cannot read the history. |
| CAR-06 | CAR-03, ARCH-07 | Define source, geography, publication date and freshness for labor information. Start with an offline dated fixture. | Missing or stale figures are clearly withheld or dated. No live feed starts without approved provenance and cost. |
| FIN-02 | FIN-03 | Map learning objectives, prerequisites and milestones to existing courses. Version one learning path before extending it. | Cycles are rejected, prerequisites work and a curriculum update preserves prior completions. |
| FIN-04 | FIN-02, CSR-05, ARCH-09 | Write course completion through the existing achievement and evidence workflow with a stable course-version key. | Retrying completion creates one achievement. A revoked result is reflected in the Record without changing rewards. |
| FIN-06 | FIN-02, FIN-05 | Extend Scenario Lab with editable hypothetical inputs, visible assumptions and reviewed educational explanations. | Changing an input updates the example without storing private values. Unreviewed advice stays unpublished. |

## 6. Founder and administration · 2

| Mission | Suggested prerequisites | First change and deliverable | Acceptance evidence |
|---|---|---|---|
| OS-FOUNDER | PHASE-01, ARCH-10, ARCH-07 | Verify /founder navigation, permission-scoped summaries, source drill-down and recovery. Start with unavailable data. | Authorized founders can recover from an error. Other roles cannot access founder data through the UI or API. |
| OS-PLATFORM-ADMIN | PHASE-01, ARCH-10, CSR-05 | Verify /admin permissions, confirmation, audit and recovery for one reversible administrative action, then cover remaining controls. | Unauthorized requests fail. An authorized action survives refresh and a retry leaves one attributable audit event. |

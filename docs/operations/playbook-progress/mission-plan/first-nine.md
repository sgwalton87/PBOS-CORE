# First nine missions · December 14, 2026

**0 complete · 9 in progress.** Each mission covers a platform requirement. Each row below describes the part shipped in [#355 and #356](record-evidence.md), then the remaining work. The plan's “Eligible” label means that PBOS can consider the mission. It does not certify completion.

| Order | Mission | Shipped | Remaining acceptance work |
|---|---|---|---|
| 1 | PHASE-01 · Identity | The Record handles logout and account switches. | Confirm account recovery, expired links and the full private-route checklist. |
| 2 | ARCH-10 · Permissions | Record summary ownership checks in the app and database. | Compare app and database reads and writes for the full set of roles and resources. |
| 3 | ARCH-02 · Data sharing | Compass and résumé field filters are in the source. | Connect the filters at every relevant engine boundary and verify immediate loss of access after revocation. |
| 4 | CSR-04 · Scholar Record | A versioned course representation preserves unknown values. | Convert the remaining sources and verify full, partial and empty records. |
| 5 | ARCH-03 · Suggestions | Review, edit or dismiss a summary correction. | Apply the same controls to generated suggestions and verify no silent changes to facts. |
| 6 | ARCH-05 · Validated updates | Summary corrections check ownership and revision. Signed-in reload passed in isolation. | Cover the other profile and achievement writes and verify concurrent edits. |
| 7 | CSR-05 · Consent and retries | Summary saves record consent and reject conflicting retries. | Apply the same contract to other writes, including simultaneous submissions. |
| 8 | ARCH-09 · Verification | Claim history records withdrawals and clears deleted profile identifiers. | Restrict verification to authorized issuers and remove revoked trust from all consumers. |
| 9 | CSR-06 · Export and deletion | Summary export and removal, link controls and deletion safeguards. | Complete portability and retention coverage. [#358](https://github.com/sgwalton87/playbook-platform/pull/358) now provides searchable achievement downloads. |

[Community Partner document resubmission](../partner-documents/README.md) is a separate onboarding repair. It does not close a Scholar Record mission. [Full 43-mission plan and completion rules](README.md).


## Live verification · December 14, 2026

[Vercel production deployment](https://vercel.com/pbos-genesis/the-playbook/547V2rZeN9ap7887ygcmPKr796ry) · [39-file release diff](https://github.com/sgwalton87/playbook-platform/compare/19d03e8f1fc5262639cb4a7cc5dff2e20db5008b...f44290d9c72761f2b109cb0eb231ba2310379ba0) · [Production asset URLs and SHA-256 hashes](../progress.json)

Vercel returned READY for `dpl_547V2rZeN9ap7887ygcmPKr796ry` on app.playbookseriesinc.org at the approved commit. The live pages served that deployment ID. Chromium checks ran signed out at 390 and 1280 pixels.

| Change | Production observation |
|---|---|
| [#358 · Record](https://app.playbookseriesinc.org/record) | Saved achievement search and JSON download code present. Signed-out visitors redirected to login. List API returned 401 with private, no-store. |
| [#359 · Recovery](https://app.playbookseriesinc.org/reset-password?error_code=otp_expired) | The expired-link error parameter produced a recovery message with no password fields. Actual password changes were tested only in isolation. |
| [#360 · Reviewed saves](https://app.playbookseriesinc.org/record) | Confirmation control and save endpoint present. Signed-out POST returned 401 with private, no-store. The database denies the unreviewed command to both anonymous and authenticated clients. |
| [#361 · Transcript](https://app.playbookseriesinc.org/transcript) | Learning download present. Signed-out visitors redirected to login and download API returned 401 with private, no-store. |
| #362 · Evidence | Issuer decision and current evidence functions installed. Anonymous execution denied. Private assignments and receipts have row-level security and no direct client access. Zero assignments at inspection. |

Supabase recorded one migration `20261214175608` named `record_atomic_review_and_evidence_authority`. Its one stored SQL entry matched the approved SHA-256 below. All seven new restrictive policies and three prior history and summary triggers were present. Community Partner evidence storage remained private. No signed-in production account or applicant documents were used.

Vercel reported the same billed total before and after the deployment and zero billed build CPU charges. Supabase remained on Free. Billing data can lag.

## Published to production

All five requests received PlaybookNoReply approval at their final commits. All applicable checks passed. The combined local development tree matched [merged main](https://github.com/sgwalton87/playbook-platform/commit/bd485886127b75fa345fc05bc96d7a8ecef1c70d). PlaybookNoReply [approved the combined production release](https://github.com/sgwalton87/playbook-platform/pull/362#issuecomment-7708563762). The optional Trusted localhost Scholar QA and archive jobs were skipped. Signed-in tests used disposable accounts, not production accounts. [Current check and release snapshot](../README.md). A passing build or approval alone does not close a mission.

| Request | Rows | Change to verify |
|---|---|---|
| [#358](https://github.com/sgwalton87/playbook-platform/pull/358) | 2, 9 | Search and download matching saved achievements across pages, excluding deleted and unrelated rows. |
| [#359](https://github.com/sgwalton87/playbook-platform/pull/359) | 1 | Reject expired or reused recovery links and verify private access after logout. |
| [#360](https://github.com/sgwalton87/playbook-platform/pull/360) | 2, 5, 6, 7 | Review, edit or discard a draft. Record consent and save the achievement, evidence and timeline atomically. Check learner authority against database permissions across all 15 registered roles. |
| [#361](https://github.com/sgwalton87/playbook-platform/pull/361) | 3, 4, 8, 9 | Limit engine inputs, preserve source identifiers, export personal learning progress and prevent inferred verification. |
| [#362](https://github.com/sgwalton87/playbook-platform/pull/362) | 8 | Check the issuer assignment, expiry, evidence revision and withdrawal. No assignments are provisioned. |

[Achievement preflight](https://github.com/sgwalton87/playbook-platform/actions/runs/49348647851/job/151863453741) · [Recovery and return login](https://github.com/sgwalton87/playbook-platform/actions/runs/49349648918) · [Achievement download](https://github.com/sgwalton87/playbook-platform/actions/runs/49340458849) · [Issuer migration and isolated profiles](https://github.com/sgwalton87/playbook-platform/actions/runs/49349449734)

## Combined release evidence · December 14

The isolated candidate includes the 39 changed files from #358–362 on top of [the last published release](https://github.com/sgwalton87/playbook-platform/commit/19d03e8f1fc5262639cb4a7cc5dff2e20db5008b). It excludes 37 other files on main. The production-mode build passed with the prior release lockfile. The focused test suite passed 133 tests on this candidate and 145 on the combined development branch. These counts overlap. They are separate from the GitHub checks on each request.

[PBOS browser check](../../../../scripts/genesis-local/achievement-check.mjs) · Run against a trusted local checkout using Node, Chromium and the Playbook dependencies. The test uses a synthetic learner, local HTTP fixtures, the actual form, saved list, download and isolated PostgreSQL transaction. It deliberately loses the first response after commit. It checks the same receipt on retry, a single saved achievement after reload and absence of private evidence links and reflection text in the downloaded file. It does not access a signed-in production account.

| Chromium width | Before save | After retry and reload | Filtered JSON |
|---|---|---|---|
| 390 px | [Review](review-390.png) | [Saved](saved-390.png) | One matching achievement |
| 1280 px | [Review](review-1280.png) | [Saved](saved-1280.png) | One matching achievement |

The published revision is `f44290d9c72761f2b109cb0eb231ba2310379ba0`. All 39 changed files matched merged main byte for byte. Local fallback `f37a18611947b3db4ccffdb4f8dd44a14b9cfe80` uses the same prior production baseline.

## Pre-release findings and migration order

A read-only schema check found the learner helper and claim event table. The live database lacked the atomic achievement command and receipt table from 20261021023624. Clean CI databases already include them. The reviewed command and issuer scope changes were pending at inspection. Applying #360 alone would have failed.

The approved release applied all three files in one transaction. The old command remains inaccessible to clients.

1. [Atomic achievement command](https://github.com/sgwalton87/playbook-platform/blob/19d03e8f1fc5262639cb4a7cc5dff2e20db5008b/supabase/migrations/20261021023624_achievement_atomic_command.sql)
2. [Consent and direct-write protections](https://github.com/sgwalton87/playbook-platform/blob/3f8ca194/supabase/migrations/20261214190000_reviewed_achievement.sql)
3. [Issuer scope and withdrawal protections](https://github.com/sgwalton87/playbook-platform/blob/02bb82ce/supabase/migrations/20261214200000_record_evidence_authority.sql)

Combined SQL SHA-256 with a newline between files is `29f90cfe5d7497536da8d081a068af43fda9ee0edc29ea7bd40857700125ceb6`. An isolated rollback removed both new tables. A subsequent isolated commit passed the database preflight. This demonstrates pre-commit rollback only. After commit, the previous app's direct inserts would be denied. A local fallback combining the last live release with #360 passed its build and 18 focused tests. It retains the consent command. It is not a deployed rollback target. Preserve receipts and issuer protections during any rollback. No issuer assignments were created.

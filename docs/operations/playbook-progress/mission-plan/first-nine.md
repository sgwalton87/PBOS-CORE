# First nine missions · December 14, 2026

**🟢 0 complete · 🟡 7 in progress · 🔴 2 blocked**. Green requires the [mission acceptance evidence](README.md) at the same revision. A passing PR is one contribution. Production publishing is tracked separately.

| Mission | Implemented work | Open requirement |
|---|---|---|
| 🔴 1 · PHASE-01 · Identity | #359 handles expired links. #363 verifies users before private screens mount and clears state when switching accounts. | Certify production recovery mail and finish the identity checklist. Supabase reports leaked-password screening disabled. The [hosted feature requires Pro](https://supabase.com/docs/guides/auth/password-security). No upgrade authorized. |
| 🟡 2 · ARCH-10 · Permissions | #360 and #365 compare API and database permissions across 15 roles for selected Record operations. #367 restricts direct writes. | Cover the remaining resource and role combinations including tables outside the Record. |
| 🟡 3 · ARCH-02 · Data sharing | #361 and #366 restrict engine fields. #368 checks learner access again before releasing an export. | Confirm relationship revocation across every engine with linked and unrelated users. |
| 🟡 4 · CSR-04 · Scholar Record | #366 projects academic and extracurricular sources with source IDs and nullable values. #368 consumes the projection. | Legacy consumers still use zero defaults. Confirm the complete permission and version contract on all consumers. |
| 🟡 5 · ARCH-03 · Suggestions | #364 and #369 separate draft decisions from factual changes. Confirmation persisted on reload in isolation. | The network screen includes demo data. Complete signed-in acceptance against real authorized recommendations. |
| 🟡 6 · ARCH-05 · Validated updates | #367 rejects stale edits and permits confirmed owner revisions. The first of two competing edits survived. | Apply equivalent validation to remaining profile writes and verify reload with independent sessions. |
| 🟡 7 · CSR-05 · Consent and retries | #360 and #367 protect creation, revision and removal. Concurrent creation produced a single saved entry. | Verify the consent and retry contract on profile writes and across all command entry points. |
| 🟡 8 · ARCH-09 · Verification | #362 and #365 bind trust to the evidence version and current issuer. #367 changes the revision after edits. | Verify every consumer drops withdrawn trust and test an independently authorized issuer journey. No issuer authority was created. |
| 🔴 9 · CSR-06 · Portability and deletion | #358, #367 and #368 cover download, correction and removal. Soft removal retains history. | Confirm retention and erasure rules with the privacy owner before permanent deletion. Verify link withdrawal and complete account portability. |

[Review and release tracker](../README.md) · [Full plan](README.md) · [Community Partner resubmission](../partner-documents/README.md) is a separate onboarding repair.

## Merged work for missions 1–9 · Awaiting release

[Merge evidence for #370–374](third-wave/README.md) · All five merged. The two database migrations and production deployment remain pending.

## Production release #363–369 · December 14, 2026

[Isolated 36-file release](https://github.com/sgwalton87/playbook-platform/compare/f44290d9c72761f2b109cb0eb231ba2310379ba0...86645365f37fac2a0a66918d8206dfa4fce49fd5) · [Production approval](https://github.com/sgwalton87/playbook-platform/pull/369#issuecomment-7709634430) · **Live**. These changes were authored by Codex. PBOS ran local evidence checks. The scheduler remains outside this work.

[Vercel deployment](https://vercel.com/pbos-genesis/the-playbook/FcFoSMQzGkcxDoivmtZxLvvLU1vt) · [Production evidence, hashes and endpoints](second-wave/live.json)

Vercel reported READY and resolved app.playbookseriesinc.org to commit `86645365f37fac2a0a66918d8206dfa4fce49fd5`. Chromium verified redirects to login at 390 and 1280 pixels for [My Record](https://app.playbookseriesinc.org/record), [Transcript](https://app.playbookseriesinc.org/transcript), [Role Intelligence](https://app.playbookseriesinc.org/role-intelligence) and [Network Intelligence](https://app.playbookseriesinc.org/network-intelligence). Explore preserved the return destination. An expired recovery link showed no password input. Seven signed-out requests on each viewport returned HTTP 401 with private, no-store caching. Signed-in testing used isolated accounts.

Supabase recorded the two files together as migration `20261214183207`. The stored SQL matched the local SHA-256. All six policies were present, the new commands denied anonymous access and the private receipts denied direct client access. Zero issuer assignments were found. The prior deployment remains the rollback target. Retain receipts and access protections during rollback.

Supabase remained on Free. Vercel reported no increase in billed costs and zero billed build CPU charges at the time of verification. Its reporting period ended before the release, so final incremental charges remain unconfirmed.

| Pull request | Reviewed head | Coverage |
|---|---|---|
| [#363](https://github.com/sgwalton87/playbook-platform/pull/363/files) | `a674a3a9` | Private session isolation and return to Explore |
| [#364](https://github.com/sgwalton87/playbook-platform/pull/364/files) | `76281ac2` | Draft summary from a saved achievement |
| [#365](https://github.com/sgwalton87/playbook-platform/pull/365/files) | `60deca26` | Check current issuer decisions |
| [#366](https://github.com/sgwalton87/playbook-platform/pull/366/files) | `236de232` | Limit engine inputs and project record sources |
| [#367](https://github.com/sgwalton87/playbook-platform/pull/367/files) | `de6ad213` | Confirm revisions and removal |
| [#368](https://github.com/sgwalton87/playbook-platform/pull/368/files) | `79aac176` | Combined download across six sections |
| [#369](https://github.com/sgwalton87/playbook-platform/pull/369/files) | `b2ccf52e` | Editable role and network recommendations on phone and desktop |

[All seven merges and 28 successful GitHub checks](second-wave/release.json) · [Merged source](https://github.com/sgwalton87/playbook-platform/commit/f4c3f7f81a71e8c1c87209dec9cf80548de14547). The full 36-file diff matched the merged files byte for byte. PlaybookNoReply approved each final head. The optional archive and Trusted localhost Scholar QA jobs were skipped. Dedicated isolated-profile jobs passed for #363, #365 and #367.

**Local checks.** The candidate built 224 pages and passed 407 tests in 80 files. The development tree before the last two responsive edits passed 419 tests. The isolated candidate excludes 37 other files including changes to test suites. The local build used the repository's default public configuration. No signed-in production records were accessed.

**Signed-out checks on the local release build.** All five requests returned HTTP 401 with `Cache-Control: private, no-store`. These covered GET for Record export, evidence, achievements and summary, plus PATCH for achievement revisions.

**Browser evidence.** Chromium ran the actual components against synthetic users at 390 and 1280 pixels. The [Record check](../../../../scripts/genesis-local/achievement-check.mjs) used PostgreSQL via PGlite with local request fixtures. It dropped a successful save response, retried, checked a downloaded JSON file, confirmed the draft left the database untouched before consent, and verified the saved summary, edits and removal after reload. The [suggestion check](../../../../scripts/genesis-local/proposal-check.mjs) recorded zero writes from local decisions. Scoped axe checks on the editors and decision groups found no serious or critical violations.

| Screen | Phone | Desktop |
|---|---|---|
| Summary confirmation | [390 px](second-wave/proposal-390.png) | [1280 px](second-wave/proposal-1280.png) |
| Role action | [390 px](second-wave/role-390.png) | [1280 px](second-wave/role-1280.png) |
| Network action | [390 px](second-wave/network-390.png) | [1280 px](second-wave/network-1280.png) |
| Removal confirmation | [390 px](second-wave/remove-390.png) | [1280 px](second-wave/remove-1280.png) |

**Database evidence.** The [concurrency check](../../../../scripts/genesis-local/achievement-race.cjs) on a disposable PostgreSQL 17.12 server used distinct sessions. Concurrent creation with one request ID produced one insert and one replay. A second writer waited for the first transaction, failed with a stale revision and left the first edit intact. The server was shut down. Before migration, production catalog checks confirmed the existing issuer function, revision trigger, row security on seven relevant tables, zero policy name collisions and neither new function installed.


| SQL migration | SHA-256 |
|---|---|
| 20261214210000_current_achievement_evidence | `bbf765457513103a02d1ebc9fba7e21fad1c040aab4e7f564a2c07eee901859f` |
| 20261214220000_revise_achievement | `0b9b0b78ef1eed9e313de095fe2cac78b9a70b79dbd123a7a57330b916cd4810` |

## Earlier release #358–362 · Live verification · December 14, 2026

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

## Previous production release #358–362

All five requests received PlaybookNoReply approval at their final commits. All applicable checks passed. The combined local development tree matched [merged main](https://github.com/sgwalton87/playbook-platform/commit/bd485886127b75fa345fc05bc96d7a8ecef1c70d). PlaybookNoReply [approved the combined production release](https://github.com/sgwalton87/playbook-platform/pull/362#issuecomment-7708563762). The optional Trusted localhost Scholar QA and archive jobs were skipped. Signed-in tests used disposable accounts, not production accounts. [Current check and release snapshot](../README.md). A passing build or approval alone does not close a mission.

| Request | Rows | Change to verify |
|---|---|---|
| [#358](https://github.com/sgwalton87/playbook-platform/pull/358) | 2, 9 | Search and download matching saved achievements across pages, excluding deleted and unrelated rows. |
| [#359](https://github.com/sgwalton87/playbook-platform/pull/359) | 1 | Reject expired or reused recovery links and verify private access after logout. |
| [#360](https://github.com/sgwalton87/playbook-platform/pull/360) | 2, 5, 6, 7 | Review, edit or discard a draft. Record consent and save the achievement, evidence and timeline atomically. Check learner authority against database permissions across all 15 registered roles. |
| [#361](https://github.com/sgwalton87/playbook-platform/pull/361) | 3, 4, 8, 9 | Limit engine inputs, preserve source identifiers, export personal learning progress and prevent inferred verification. |
| [#362](https://github.com/sgwalton87/playbook-platform/pull/362) | 8 | Check the issuer assignment, expiry, evidence revision and withdrawal. No assignments are provisioned. |

[Achievement preflight](https://github.com/sgwalton87/playbook-platform/actions/runs/49348647851/job/151863453741) · [Recovery and return login](https://github.com/sgwalton87/playbook-platform/actions/runs/49349648918) · [Achievement download](https://github.com/sgwalton87/playbook-platform/actions/runs/49340458849) · [Issuer migration and isolated profiles](https://github.com/sgwalton87/playbook-platform/actions/runs/49349449734)

## Combined evidence for #358–362 · December 14

The isolated candidate includes the 39 changed files from #358–362 on top of [the last published release](https://github.com/sgwalton87/playbook-platform/commit/19d03e8f1fc5262639cb4a7cc5dff2e20db5008b). It excludes 37 other files on main. The production-mode build passed with the prior release lockfile. The focused test suite passed 133 tests on this candidate and 145 on the combined development branch. These counts overlap. They are separate from the GitHub checks on each request.

[PBOS browser check](../../../../scripts/genesis-local/achievement-check.mjs) · Run against a trusted local checkout using Node, Chromium and the Playbook dependencies. The test uses a synthetic learner, local HTTP fixtures, the actual form, saved list, download and isolated PostgreSQL transaction. It deliberately loses the first response after commit. It checks the same receipt on retry, a single saved achievement after reload and absence of private evidence links and reflection text in the downloaded file. It does not access a signed-in production account.

| Chromium width | Before save | After retry and reload | Filtered JSON |
|---|---|---|---|
| 390 px | [Review](review-390.png) | [Saved](saved-390.png) | One matching achievement |
| 1280 px | [Review](review-1280.png) | [Saved](saved-1280.png) | One matching achievement |

The published revision is `f44290d9c72761f2b109cb0eb231ba2310379ba0`. All 39 changed files matched merged main byte for byte. Local fallback `f37a18611947b3db4ccffdb4f8dd44a14b9cfe80` uses the same prior production baseline.

## Earlier migration order for #358–362

A read-only schema check found the learner helper and claim event table. The live database lacked the atomic achievement command and receipt table from 20261021023624. Clean CI databases already include them. The reviewed command and issuer scope changes were pending at inspection. Applying #360 alone would have failed.

The approved release applied all three files in one transaction. The old command remains inaccessible to clients.

1. [Atomic achievement command](https://github.com/sgwalton87/playbook-platform/blob/19d03e8f1fc5262639cb4a7cc5dff2e20db5008b/supabase/migrations/20261021023624_achievement_atomic_command.sql)
2. [Consent and direct-write protections](https://github.com/sgwalton87/playbook-platform/blob/3f8ca194/supabase/migrations/20261214190000_reviewed_achievement.sql)
3. [Issuer scope and withdrawal protections](https://github.com/sgwalton87/playbook-platform/blob/02bb82ce/supabase/migrations/20261214200000_record_evidence_authority.sql)

Combined SQL SHA-256 with a newline between files is `29f90cfe5d7497536da8d081a068af43fda9ee0edc29ea7bd40857700125ceb6`. An isolated rollback removed both new tables. A subsequent isolated commit passed the database preflight. This demonstrates pre-commit rollback only. After commit, the previous app's direct inserts would be denied. A local fallback combining the last live release with #360 passed its build and 18 focused tests. It retains the consent command. It is not a deployed rollback target. Preserve receipts and issuer protections during any rollback. No issuer assignments were created.

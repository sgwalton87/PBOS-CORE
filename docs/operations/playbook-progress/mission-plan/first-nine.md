# Missions 1–9 · December 15, 2026

**56 tracked changes live, 36 primarily supporting missions 1–9.** The latest release adds one availability and usability change across opportunities and applications. Count each change once even when it supports multiple missions.

**9 of 9 have shipped work · 0 of 9 fully verified · 7 in progress · 2 blocked on outside decisions.**

A change is a specific improvement, such as rejecting a duplicate save. A mission is the outcome a person must be able to rely on across the app. For example, [#372](https://github.com/sgwalton87/playbook-platform/pull/372) supports safe edits, permissions and consent. It counts once in the release total. The evidence below records each benefit separately.

| Mission | Shipped work | What we checked | What still needs proof |
|---|---|---|---|
| 🔴 1 · Sign-in and recovery | [#385](https://github.com/sgwalton87/playbook-platform/pull/385) [#377](https://github.com/sgwalton87/playbook-platform/pull/377) [#359](https://github.com/sgwalton87/playbook-platform/pull/359) [#363](https://github.com/sgwalton87/playbook-platform/pull/363) [#374](https://github.com/sgwalton87/playbook-platform/pull/374) · Expired links, private sessions and access by shared link | A signed-in Scholar Athlete reloaded Profile and saw saved answers. Earlier checks covered a partner session and expired reset links. | Confirm production recovery mail and complete the identity checklist. Supabase leaked-password screening is disabled. The [hosted option requires Pro](https://supabase.com/docs/guides/auth/password-security). No upgrade was made. |
| 🟡 2 · Permissions | [#380](https://github.com/sgwalton87/playbook-platform/pull/380) [#384](https://github.com/sgwalton87/playbook-platform/pull/384) [#376](https://github.com/sgwalton87/playbook-platform/pull/376) [#377](https://github.com/sgwalton87/playbook-platform/pull/377) [#378](https://github.com/sgwalton87/playbook-platform/pull/378) [#360](https://github.com/sgwalton87/playbook-platform/pull/360) [#365](https://github.com/sgwalton87/playbook-platform/pull/365) [#367](https://github.com/sgwalton87/playbook-platform/pull/367) [#370](https://github.com/sgwalton87/playbook-platform/pull/370) [#372](https://github.com/sgwalton87/playbook-platform/pull/372) [#373](https://github.com/sgwalton87/playbook-platform/pull/373) · Owner, learner and issuer permissions | Network showed one task-enabled helper. Both invitation management and support APIs rejected signed-out reads with HTTP 401 and private, no-store headers. | Recheck a partner after #377. Compare API and database permissions for the remaining resource and role combinations. |
| 🟡 3 · Sharing | [#380](https://github.com/sgwalton87/playbook-platform/pull/380) [#386](https://github.com/sgwalton87/playbook-platform/pull/386) [#376](https://github.com/sgwalton87/playbook-platform/pull/376) [#378](https://github.com/sgwalton87/playbook-platform/pull/378) [#361](https://github.com/sgwalton87/playbook-platform/pull/361) [#366](https://github.com/sgwalton87/playbook-platform/pull/366) [#368](https://github.com/sgwalton87/playbook-platform/pull/368) [#370](https://github.com/sgwalton87/playbook-platform/pull/370) · Limit shared fields and recheck access | The invitation list matched the pending count. A reminder draft matched the invitee and received-invitations link. Cancelling withdrawal and refreshing preserved the invitation. | Demonstrate that removing a relationship cuts off access on the next request through each connected engine. |
| 🟡 4 · Academic record | [#381](https://github.com/sgwalton87/playbook-platform/pull/381) [#375](https://github.com/sgwalton87/playbook-platform/pull/375) [#377](https://github.com/sgwalton87/playbook-platform/pull/377) [#379](https://github.com/sgwalton87/playbook-platform/pull/379) [#361](https://github.com/sgwalton87/playbook-platform/pull/361) [#366](https://github.com/sgwalton87/playbook-platform/pull/366) [#371](https://github.com/sgwalton87/playbook-platform/pull/371) · Preserve source IDs and missing grades or credits | The signed-in Transcript showed its upload control, A–G requirements and reported subjects. No visible load alert or horizontal overflow at the tested width. | Check empty, partial and full records across all consumers for consistent versions, source IDs and missing values. |
| 🟡 5 · Recommendations | [#391](https://github.com/sgwalton87/playbook-platform/pull/391) [#388](https://github.com/sgwalton87/playbook-platform/pull/388) [#386](https://github.com/sgwalton87/playbook-platform/pull/386) [#378](https://github.com/sgwalton87/playbook-platform/pull/378) [#364](https://github.com/sgwalton87/playbook-platform/pull/364) [#369](https://github.com/sgwalton87/playbook-platform/pull/369) [#370](https://github.com/sgwalton87/playbook-platform/pull/370) · Direct invitation follow-up and reviewed requests for help | Signed-in desktop and 404 px layout passed draft decisions, undo and dismissal. Record, badges and PBOS outbox matched before and after. Network refresh and reload kept one connection, one pending invitation and one helper. | Repeat on a physical phone and after a network reconnect. Verify revocation using a designated test helper. Finish mobile accessibility and denied-access checks. |
| 🟡 6 · Safe edits | [#382](https://github.com/sgwalton87/playbook-platform/pull/382) [#355](https://github.com/sgwalton87/playbook-platform/pull/355) [#367](https://github.com/sgwalton87/playbook-platform/pull/367) [#372](https://github.com/sgwalton87/playbook-platform/pull/372) · Check revisions before saving | Opening and cancelling an edit and a removal preserved the visible Record. Isolated database checks rejected stale revisions. | Confirm the complete save and reload flow in both editors, including competing signed-in sessions. |
| 🟡 7 · Consent and retries | [#389](https://github.com/sgwalton87/playbook-platform/pull/389) [#382](https://github.com/sgwalton87/playbook-platform/pull/382) [#387](https://github.com/sgwalton87/playbook-platform/pull/387) [#360](https://github.com/sgwalton87/playbook-platform/pull/360) [#367](https://github.com/sgwalton87/playbook-platform/pull/367) [#372](https://github.com/sgwalton87/playbook-platform/pull/372) · Save receipts and reject conflicting retries | Before #390 the request link opened the creation prompt. The learner has no application workspace. Isolated tests covered retries and a fresh receipt. No live request was sent. | Verify the first-workspace handoff, then use a designated workspace and consenting test recipient for interrupted sends, unique receipts and delivery. Repeat for all save commands. |
| 🟡 8 · Verification | [#383](https://github.com/sgwalton87/playbook-platform/pull/383) [#362](https://github.com/sgwalton87/playbook-platform/pull/362) [#365](https://github.com/sgwalton87/playbook-platform/pull/365) [#373](https://github.com/sgwalton87/playbook-platform/pull/373) · Assigned issuer decisions and withdrawals | The signed-in issuer page showed no current assignments. Isolated tests covered assignment and revocation. | An independently assigned issuer must verify and withdraw evidence. Check every badge and audit entry afterwards. |
| 🔴 9 · Export and deletion | [#384](https://github.com/sgwalton87/playbook-platform/pull/384) [#356](https://github.com/sgwalton87/playbook-platform/pull/356) [#358](https://github.com/sgwalton87/playbook-platform/pull/358) [#368](https://github.com/sgwalton87/playbook-platform/pull/368) [#374](https://github.com/sgwalton87/playbook-platform/pull/374) · Downloads, removal and expiring shares | The JSON download control was visible. Removal required separate confirmation and was cancelled. Prior missing-link checks exposed no Record data. | Confirm a real share stops working after withdrawal and exports contain only the owner’s data. The privacy owner must approve retention and erasure rules before permanent deletion. |

[All tracked changes](../README.md) · [Acceptance criteria](README.md) · [Earlier Record tests](record-evidence.md)

## Mission 5 · Recommendation safety · December 15 UTC

**In progress.** The decision to use wording is separate from the decision to save. Only an authorized issuer can verify evidence. A staged suggestion has no verification status.

| Check | Result | Evidence |
|---|---|---|
| Signed-in learner | 🟢 Observed on 331cdd0c | Refresh kept one connection, one pending invitation and one helper. The visible Record and badge pages matched after reminder preview. Dismissing suggested wording preserved the reloaded Record. |
| Preview decisions | 🟢 Isolated on 6b54ee4 | [Browser QA](https://github.com/sgwalton87/playbook-platform/actions/runs/49432940245/job/152162425508) passed 21/21. Three runs used the Record and role choice components with synthetic responses at desktop, 834 px and 390 px. Editing, deferring, resuming, accepting into a draft, undoing, dismissing and reloading generated zero non-GET requests. |
| Unit and build checks | 🟢 Passed on 6b54ee4 | [GitHub validation](https://github.com/sgwalton87/playbook-platform/actions/runs/49432940238/job/152162426127) passed 1,372 tests across 318 files, lint, PBOS audit and production build. The signed-in localhost workflow was skipped. |
| Database boundary | 🟢 Read-only inspection | The anonymous role lacks execute access on the summary command. The underlying function checks learner status, active record ownership, revision, request key and consent. It writes a receipt and updates the summary. This inspection does not certify downstream triggers. |
| Unsaved writing | 🟢 Released | [#391](https://github.com/sgwalton87/playbook-platform/pull/391) restored undo. [Production script](https://app.playbookseriesinc.org/_next/static/chunks/app/record/page-eb4daf5194fc7c4f.js?dpl=dpl_FQTRUX3UvwuibQRNTiCHEtnYf6qc) contains undo and explicit confirmation. Anonymous summary reads returned 401 with private, no-store headers. |
| Signed-in production | 🟢 Desktop · 49d2bc14 | On Dec 15, 01:06–01:09 UTC, app.playbookseriesinc.org served dpl_FQTRUX3UvwuibQRNTiCHEtnYf6qc. In /record an edited suggestion survived deferral and resume. Use in draft inserted it. Undo restored the exact prior unsaved text. Review exposed a separate confirmation. Dismissing the change and suggestion and reloading left no summary and an empty draft. No save was submitted. |
| Role and accessibility | 🟢 Keyboard and layout checks | Tab moved from Edit suggestion to Use in draft. After deferral focus returned to the page and the next Tab reached Resume. Enter operated the decision buttons. At 404 CSS px via browser zoom, Record, role and network had no document overflow. In /role-intelligence edit, defer, accept and dismiss worked at both widths. A second Accept at 404 px cleared selection. Reload reset all three choices. |
| Persistence and PBOS | 🟢 Before and after | At 01:06:21 and 01:08:43 UTC, read-only fingerprints of complete rows in playbook_records, achievement_badges, earned_badges, user_badges and pbos_notification_outbox matched for each table. No governed badges appeared. This checks final state, not transient events. |
| Network and device | 🟡 Partial | /network-intelligence showed one active connection, one pending invitation and one task helper after refresh and full reload. A reload does not establish offline recovery. Repeat after disconnect and reconnect on desktop and phone. Revoke task access on a designated test relationship and verify loss of the helper and denial of the action. No live relationship changed. |
| Phone finding · Opportunities and applications | 🔴 Production connector missing | A learner on iPhone saw a missing server configuration message when refreshing guidance, a generic preview banner and invisible application labels. The app project lists connector settings only in Preview. [#392](https://github.com/sgwalton87/playbook-platform/pull/392) at 9690c0c addresses labels, availability and safe errors. Local production build and 133 targeted tests passed. PlaybookNoReply approved the exact head. Merged at 8aaf50a. [Eight runtime files](https://github.com/sgwalton87/playbook-platform/compare/49d2bc14345ff741c68cd5755ad8bce340b44d8a...d2377d43652077280324c564edde363ae964c051) matched main and nine isolated tests passed. [Production](https://app.playbookseriesinc.org/api/deployment) returned d2377d4 on December 15 UTC. Both scripts contained the new availability messages. Anonymous GET and POST to the workspace, opportunity and support routes returned 401 without exposing configuration names. Signed-in localhost QA was skipped. Production still needs a verified signed endpoint, production credentials and journey approvals. Verify delivery and repeat on phone. These screenshots do not verify Record undo, reconnect or permission revocation. |
| Independent proof | 🟡 Partial | [Approval](https://github.com/sgwalton87/playbook-platform/pull/391#pullrequestreview-6342441280) and [two-file deployment](https://github.com/sgwalton87/playbook-platform/compare/36d03ca5e36a891e887327fae1ee867d5d93739b...49d2bc14345ff741c68cd5755ad8bce340b44d8a) verified. The outbox and desktop keyboard checks above passed. Mobile accessibility and permission denial remain open. Preserve the distinction between draft, save and issuer verification. |

The Network links now open tasks directly. Exercise decision controls on the Record and role recommendations. Do not count a reminder preview as acceptance of suggested wording. No production data was changed during this check.

## Signed-in production check · December 15 UTC

[Live release](https://vercel.com/pbos-genesis/the-playbook/75CpTBUKpSGko7K76w6TLXq6FhF8) · [11 application files](https://github.com/sgwalton87/playbook-platform/compare/ecb8dd0031b0eb38949533c2c1ef7c3721fd39bd...331cdd0c763c8037d6b95d49b6a8686e7007f66a) · [Release approval](https://github.com/sgwalton87/playbook-platform/pull/389#pullrequestreview-6341744821)

The signed-in Scholar Athlete check used cloud Chrome. No messages were sent, invitations withdrawn or learner records changed. Comparing visible views does not establish database equality. The 390 px and 1280 px interaction tests used sample data. Live checks at both widths covered signed-out redirects.

The Network workflow from #388 replaced #349’s temporary choices. Only the role portion of #369 still counts. The workspace retry component from #326 and the repeat request action from #389 are included. The dashboard before these releases counted 51 changes.

**Gap fixed in production, signed-in retest pending** — With no application, the learner followed a creation link to a page containing another creation link to itself. [PR #390](https://github.com/sgwalton87/playbook-platform/pull/390) focuses the existing form and loads support options once the first application exists. The fix passed 214 focused tests and the PR build. [Production release](https://vercel.com/pbos-genesis/the-playbook/46DVVgSqfVgrNPjnMmd2DVWzuz5Z) contains [only the two workspace components](https://github.com/sgwalton87/playbook-platform/compare/331cdd0c763c8037d6b95d49b6a8686e7007f66a...36d03ca5e36a891e887327fae1ee867d5d93739b). The [live script](https://app.playbookseriesinc.org/_next/static/chunks/app/application-workspaces/page-b6a79507d4514a06.js?dpl=dpl_46DVVgSqfVgrNPjnMmd2DVWzuz5Z) contains the creation anchor and request actions. Both private APIs again rejected signed-out access. The cloud session disconnected before a signed-in retest. This fourth addition counts under applications. No mission was closed by the deployment.

## Production release #380–387 · December 14

[Production approval](https://github.com/sgwalton87/playbook-platform/pull/387#issuecomment-7716826668) · [12-file diff](https://github.com/sgwalton87/playbook-platform/compare/9d65ea17355d76a6ea19da26cc71b2f72f17ef74...ecb8dd0031b0eb38949533c2c1ef7c3721fd39bd) · [Manifest](fifth-wave/manifest.sha256) · [Production assets](fifth-wave/live.json) · [Signed-out API results](fifth-wave/api.log) · [Launch readiness](../launch-readiness.md)

Vercel resolved app.playbookseriesinc.org to [deployment 6uum6pCknu4hNcLZmknKGcdHWGd2](https://vercel.com/pbos-genesis/the-playbook/6uum6pCknu4hNcLZmknKGcdHWGd2) at ecb8dd00. All 12 files match c6e88915. Rollback target 5bgpcLxgdsDnpGh6cfLU8dZ1GaAY at 9d65ea17. No database changes. The messages, support and export APIs denied anonymous requests with 401, private no-store and nosniff headers. Client bundle hashes confirm delivery. Signed-in production verification remains open.

[Signed-out Chromium results](fifth-wave/signed-out.txt) cover six login redirects and expired-link handling at 390 and 1280 pixels. Direct Chromium navigation rejected the cloud certificate. The test fetched first-party GET responses through TLS-verified curl and rendered them in Chromium. It did not exercise login or third-party services. The Vercel billing total was unchanged across checks, but the reporting window ended before deployment.

The isolated build generated 226 pages. Release tests passed 344/344. The original Transcript layout check was superseded by the merged #379 test. The broader main suite passed 344/346 against the isolated app. Two tests for [workspace recovery](https://github.com/sgwalton87/playbook-platform/commit/3ce188c) also failed against the prior production source. The workspace fix is outside this deployment. The release run used the prior workspace test unchanged. [Post-merge public QA](https://github.com/sgwalton87/playbook-platform/actions/runs/49414771795) passed on main. Scholar QA was skipped.

| Change | Missions | Remaining verification |
|---|---|---|
| [#380](https://github.com/sgwalton87/playbook-platform/pull/380/files) · Protect private inbox and support responses | 2, 3 | Check cache headers and error messages for authorized and denied requests. |
| [#381](https://github.com/sgwalton87/playbook-platform/pull/381/files) · Retry incomplete Transcript reads | 4 | Interrupt each academic source and verify recovery without resubmission. |
| [#382](https://github.com/sgwalton87/playbook-platform/pull/382/files) · Keep summary drafts after conflicting saves | 6, 7 | Exercise competing signed-in edits and owner changes. |
| [#383](https://github.com/sgwalton87/playbook-platform/pull/383/files) · Expire open issuer confirmations | 8 | Verify expiry in an assigned issuer session. |
| [#384](https://github.com/sgwalton87/playbook-platform/pull/384/files) · Validate Record downloads before saving | 2, 9 | Check owner-only exports and manual saving on a phone. |
| [#385](https://github.com/sgwalton87/playbook-platform/pull/385/files) · Renew recovery checks after interrupted requests | 1 | Verify production mail delivery and interrupted recovery. |
| [#386](https://github.com/sgwalton87/playbook-platform/pull/386/files) · Recover network suggestions on reconnect | 3, 5 | Verify reconnection and revoked access on two devices. |
| [#387](https://github.com/sgwalton87/playbook-platform/pull/387/files) · Prevent duplicate saves after reopening a draft | 7 | Check interrupted saves and receipts on a designated test account. |

## Earlier signed-in observations · Before #375–379

The Brand Partner dashboard survived a full reload. My Profile loaded saved answers. The network page explained that a learner account was required. The issuer page showed no current assignments. No test records were created, edited or downloaded. No organization or personal identifiers are included in this report.

Two screen checks failed. My Record displayed learner controls alongside a misleading sign-in error. Transcript showed upload controls under an organization identity. This does not demonstrate access to another account’s data. Partner restrictions need a production recheck after #377. The earlier signed-out checks remain listed under their original release.

The Scholar Athlete session loaded an existing achievement twice, with a visit to another screen in between. No edits, uploads, exports or share links were attempted. Network Intelligence displayed “We couldn’t load your network” again after Refresh network. Aggregate production logs showed four failed helper reads. The installed client produced a PostgreSQL array literal for a JSONB field. A read-only check with constants rejected that literal and confirmed the JSON filter excludes messaging-only access. This was the pre-release failure.

## Production release #375–379 · December 14

Merged to main on December 14 — [#375](https://github.com/sgwalton87/playbook-platform/commit/461fc1d8e46e0e97230811ad8ed77fc2957ee7e4), [#376](https://github.com/sgwalton87/playbook-platform/commit/41432538a6b6f177859ad32e73c9737c9b0f6f88), [#377](https://github.com/sgwalton87/playbook-platform/commit/632c3d64fbc0a9bdc61539f8059d8d44703aad16) and [#379](https://github.com/sgwalton87/playbook-platform/commit/bd51be82f0018cf02e1eec22a5c557da2d88f0cc). [#378 received renewed approval](https://github.com/sgwalton87/playbook-platform/pull/378#pullrequestreview-6338690950) against main. It [merged into main](https://github.com/sgwalton87/playbook-platform/commit/885c4348bb071aea924d9bfcb96ca526a3b44d29) after validation and the dependency audit passed.

The [15-file candidate manifest](release-375-379.sha256) covers 14 application files and one SQL migration relative to 3f376775. All 15 SHA-256 hashes matched merged main at 885c4348. The local build generated 226 pages and 204 tests passed using installed dependencies and the updated tests. The isolated role rerun passed mobile and tablet. The separate localhost Scholar CI step was skipped. Vercel resolved [live Playbook](https://app.playbookseriesinc.org) to [deployment 5bgpcLxgdsDnpGh6cfLU8dZ1GaAY](https://vercel.com/pbos-genesis/the-playbook/5bgpcLxgdsDnpGh6cfLU8dZ1GaAY) at [9d65ea17](https://github.com/sgwalton87/playbook-platform/compare/3f376775f482fcbc3a9a9c73bf49d21a6bd4ba14...9d65ea17355d76a6ea19da26cc71b2f72f17ef74). [Release approval](https://github.com/sgwalton87/playbook-platform/pull/379#issuecomment-7712454965) · [Live assets and hashes](fourth-wave/live.json) · [Signed-out browser checks](fourth-wave/signed-out.txt).

Supabase applied current_support_access as 20261214201638. The stored SQL SHA-256 matches the manifest. Both policies and the conversation function require an active relationship without an end date for support access. Messaging permission alone still permits existing conversations. New delegated requests require task permission. The function denies anonymous execution. Signed-out requests to messages, application support and the network summary all returned 401.

The previous Vercel deployment dpl_Be7eRpZqkDf6kqytsRvgDeziCpWt is the app fallback. Retain the database access protections during rollback. Supabase remained on Free. The Vercel billed total was unchanged before and after deployment, with zero billed build CPU. The reporting window ends at 08:00 UTC before release, so final incremental cost is unconfirmed.

- [#379 · Mission 4](https://github.com/sgwalton87/playbook-platform/pull/379/files) · f67274f4. Shared dashboard design and stacked subject details. The build and 139 tests passed. Four sample screen widths checked. Verify the live signed-in layout, print and export after release.
- [#378 · Missions 2, 3 and 5](https://github.com/sgwalton87/playbook-platform/pull/378/files) · c10b3d30. Depends on #376. The client serialization test failed before correction. All 66 targeted tests passed afterwards. Release together and verify learner counts and authorized support requests.
- [#377 · Missions 1, 2 and 4](https://github.com/sgwalton87/playbook-platform/pull/377/files) · d6f88ecd. Restrict Record and Transcript forms to eligible learners. All 15 roles covered locally. Recheck both screens as a partner and Scholar after release.

- [#375 · Mission 4](https://github.com/sgwalton87/playbook-platform/pull/375/files) · 2e70afa9. The example with three completed and five in-progress credits previously showed eight earned. Eleven new cases reproduced the issue. All 132 targeted tests passed locally. Verify the fix after release.
- [#376 · Missions 2 and 3](https://github.com/sgwalton87/playbook-platform/pull/376/files) · 6c3ad2d4. The isolated database denied access after end date, permission removal and termination. The API tests checked lookup filters before delivery. Verify after deployment with independent accounts. Other engines still need their own checks.

[All 100 mission rows](../mission-coverage.md) · [Review queue](../reviews.md)

## Decisions and access still needed

- [Identity requirements](https://github.com/sgwalton87/playbook-platform/blob/33adadad529138a69ec7b349cef4eaab33818a55/docs/MASTER_CHECKLIST.md#L71) require production mail delivery and the Supabase Auth setting. Do not mark either passed based on a local email test.
- [Playbook data governance](https://github.com/sgwalton87/playbook-platform/blob/33adadad529138a69ec7b349cef4eaab33818a55/docs/PPS/PPS-011_DATA_GOVERNANCE.md#L153-L159) leaves retention periods for a future decision. Verify approved periods, exceptions and deletion handling before implementing permanent removal.
- Use designated test accounts containing synthetic data. A Scholar sign-in can verify learner screens. Independently assigned issuer and supporter roles are needed to verify both sides of those workflows.

## Production release [#370](https://github.com/sgwalton87/playbook-platform/pull/370)–374

[Live Playbook](https://app.playbookseriesinc.org) · [Production approval](https://github.com/sgwalton87/playbook-platform/pull/374#issuecomment-7710867388) · [Vercel](https://vercel.com/pbos-genesis/the-playbook/Be7eRpZqkDf6kqytsRvgDeziCpWt) · [32-file comparison](https://github.com/sgwalton87/playbook-platform/compare/86645365f37fac2a0a66918d8206dfa4fce49fd5...3f376775f482fcbc3a9a9c73bf49d21a6bd4ba14) · [Live evidence](third-wave/live.json) · [Review history](third-wave/README.md)

The previous release served 3f376775. All 30 application files and both SQL files match merged main. Supabase applied 20261214191646 and 20261214191652. Both stored SQL hashes matched. Both functions deny anonymous execution. The profile revision trigger is enabled and row-level security protects receipts.

Chromium verified access controls at 390 and 1280 pixels. The issuer, network, export and other private endpoints returned 401 with no-store caching. No signed-in production records were changed or tested. The [database test](../../../../scripts/genesis-local/profile-race.cjs) used the deployed SQL with synthetic records in local PostgreSQL 17.12.

Supabase stayed on Free. Vercel reported the same billed total before and after release and zero billed build CPU. Billing may lag. The app rollback target is dpl_FcFoSMQzGkcxDoivmtZxLvvLU1vt. Retain receipts and revisions on rollback.

## Previous releases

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

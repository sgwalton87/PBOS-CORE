# Missions 1–9 · Five changes merged on December 14, 2026

[Mission checklist](../first-nine.md) · [GitHub approvals, checks and file hashes](merged.json)

All five merge commits are ancestors of [main at 33adadad](https://github.com/sgwalton87/playbook-platform/commit/33adadad529138a69ec7b349cef4eaab33818a55). Its Git tree matches the combined local checkout. The diff covers 46 files. The deployed production scope contains 30 application files and two migrations. Both migrations and the isolated production deployment are now [verified](live.json).

| PR | PlaybookNoReply | Merge | Passed checks |
|---|---|---|---|
| [#370](https://github.com/sgwalton87/playbook-platform/pull/370) | [Approved d47c9026](https://github.com/sgwalton87/playbook-platform/pull/370#pullrequestreview-6337531883) | [2a075024](https://github.com/sgwalton87/playbook-platform/commit/2a075024f0b988c39807417c70668fae2672dab7) | 3 |
| [#371](https://github.com/sgwalton87/playbook-platform/pull/371) | [Approved 910c8d9d](https://github.com/sgwalton87/playbook-platform/pull/371#pullrequestreview-6337550817) | [dfe3677d](https://github.com/sgwalton87/playbook-platform/commit/dfe3677dff761bf67fb336b4b2a7061d08a18c76) | 3 |
| [#372](https://github.com/sgwalton87/playbook-platform/pull/372) | [Approved b0cea7e6](https://github.com/sgwalton87/playbook-platform/pull/372#pullrequestreview-6337565622) | [33adadad](https://github.com/sgwalton87/playbook-platform/commit/33adadad529138a69ec7b349cef4eaab33818a55) | 6 |
| [#373](https://github.com/sgwalton87/playbook-platform/pull/373) | [Approved 1166e7ff](https://github.com/sgwalton87/playbook-platform/pull/373#pullrequestreview-6337579152) | [29113013](https://github.com/sgwalton87/playbook-platform/commit/29113013029bc6c7dd220ad5a66a4067f332c97a) | 6 |
| [#374](https://github.com/sgwalton87/playbook-platform/pull/374) | [Approved 66a9c5e8](https://github.com/sgwalton87/playbook-platform/pull/374#pullrequestreview-6337589362) | [0e93340c](https://github.com/sgwalton87/playbook-platform/commit/0e93340c1ffa206bc03027483f44b130091e1d3e) | 3 |

GitHub skipped archive and Trusted localhost Scholar QA on each PR. The separate isolated recovery checks passed on #372 and #373.

## Original review packet · For reference only

The suggested comments below were prepared before merge. The table above links to the actual approvals.

## [#370 · Support network](https://github.com/sgwalton87/playbook-platform/pull/370/files) · Missions 2, 3 and 5

[Checks](https://github.com/sgwalton87/playbook-platform/pull/370/checks) · [Phone](network-390.png) · [Desktop](network-1280.png)

> I independently approve #370 at `d47c9026` for merge after required checks pass. Show only the signed-in learner’s authorized counts. Exclude ended relationships, private messages and contact details. Refresh must clear prior choices and recheck access. Accepting a suggestion must never send a message or grant permission. This approval covers merge only.

## [#371 · Incomplete transcripts](https://github.com/sgwalton87/playbook-platform/pull/371/files) · Mission 4

[Checks](https://github.com/sgwalton87/playbook-platform/pull/371/checks)

> I independently approve #371 at `910c8d9d` for merge after required checks pass. Missing credits must stay unknown, reported zeros must remain visible, and incomplete A–G records must not produce a misleading overall percentage. Preserve the learner’s original records. This approval covers merge only.

## [#372 · Profile saves](https://github.com/sgwalton87/playbook-platform/pull/372/files) · Missions 2, 6 and 7

[Checks](https://github.com/sgwalton87/playbook-platform/pull/372/checks) · The revised persistence audit checks both the receipt and the owner’s saved row.

> I independently approve #372 at `b0cea7e6` for merge after required checks pass. Both editors must reject stale saves, confirm the owner’s saved revision, and reuse the same receipt for identical retries. Keep raw answers out of receipts. This excludes production migration and deployment.

## [#373 · Issuer decisions](https://github.com/sgwalton87/playbook-platform/pull/373/files) · Missions 2 and 8

[Checks](https://github.com/sgwalton87/playbook-platform/pull/373/checks) · Includes the 141st route in the design inventory.

> I independently approve #373 at `1166e7ff` for merge after required checks pass. Show only the signed-in issuer’s current assignments. Require confirmation for verification or withdrawal, preserve audit history, and exclude private files, notes and learner identifiers. This grants no issuer assignments or production changes.

## [#374 · Portfolio links](https://github.com/sgwalton87/playbook-platform/pull/374/files) · Missions 1 and 9

[Checks](https://github.com/sgwalton87/playbook-platform/pull/374/checks) · An already downloaded copy cannot be recalled.

> I independently approve #374 at `66a9c5e8` for merge after required checks pass. Only generated portfolio links may open signed out. Keep owner-selected fields and expiry checks in force, clear expired content, and honor revocation on the next access. This approval covers merge only.

## Local evidence · December 14, 2026

Codex assembled all five on main f4c3f7f8. The combined application built 226 pages. 499 targeted tests passed across 100 files. Lint reported six warnings and zero errors. The revised persistence and design checks also passed separately. The changes since the build started were confined to tests and design records.

- [Browser check](../../../../../scripts/genesis-local/proposal-check.mjs) used synthetic counts at 390 and 1280 pixels. Summary, role and network decisions passed without writes. Screenshots show selected controls. This does not certify signed-in production access.
- [Concurrent profile check](../../../../../scripts/genesis-local/profile-race.cjs) used isolated PostgreSQL 17.12 with an owner-only fixture. The second save waited for the first transaction and then failed as stale. The winner persisted. Repeating it returned the same revision with one receipt. Changing the payload on retry failed.
- The two draft migrations remain unapplied to production. The scheduler was not used.

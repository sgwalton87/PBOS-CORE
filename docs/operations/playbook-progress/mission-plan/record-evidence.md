# Scholar Record · Partial implementation for missions 1–9

**Current status** · [#356](https://github.com/sgwalton87/playbook-platform/pull/356) passed the retention and signed-in checks. Independent review and release approval remain pending. [Follow-up evidence](#follow-up-evidence)

[Merged #355](https://github.com/sgwalton87/playbook-platform/pull/355) · [Tested Playbook revision](https://github.com/sgwalton87/playbook-platform/commit/8e8a5c180eee4fb39a31eb7639be5ad9295c69dc) · [Per-mission gaps](https://github.com/sgwalton87/playbook-platform/blob/8e8a5c180eee4fb39a31eb7639be5ad9295c69dc/docs/RECORD_WAVE_ONE.md) · [Checks](https://github.com/sgwalton87/playbook-platform/pull/355/checks)

Codex wrote the draft. PBOS ran a local verification script on demand. The scheduler stayed off. These are sample records in an isolated component, with no production accounts or hosted writes.

| Chromium width | Proposal left saved data unchanged | Confirm and reload | Read downloaded JSON | Remove and reload |
|---|---|---|---|---|
| [375 px](record-375.png) | Passed | Passed | Passed | Passed |
| [1280 px](record-1280.png) | Passed | Passed | Passed | Passed |

The browser exercised the actual SummaryReview component. The local transport passed requests to PostgreSQL through PGlite, using the graph migration, learner eligibility predicate and summary migration. Each run observed exactly two writes. After reload the JSON contained only version, saved text and revision. The second reload showed an empty summary.

The harness substitutes identity and HTTP transport. The route has a separate mocked-client test. Neither test proves hosted sign-in or certification of the full application. Independent issuer authorization, retention policy and signed-in acceptance remain open.

## Repeat locally with the follow-up

Use a trusted Playbook checkout at commit `3c2c74f` with dependencies installed. Run from the PBOS-CORE root with Chromium already installed. Omit CHROMIUM_PATH if Playwright manages Chromium.

```sh
CHROMIUM_PATH=/usr/bin/chromium node scripts/genesis-local/record-check.mjs ../playbook-platform ./record-evidence
```

In the Playbook checkout run `npm test -- record-summary` to exercise the seven component, adapter, API and database tests.

## GitHub evidence for 8e8a5c1

Six checks passed. [CI and dependency audit](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066481), [public browser QA](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066493), [database replay](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066478), [marketplace boundary](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066459) and [isolated profile recovery](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066515) succeeded. The last job passed onboarding persistence and mobile and tablet journeys for 15 roles. Trusted localhost Scholar QA and archive were skipped. PlaybookNoReply approved the reviewed commit. GitHub merged it as 576151f.

## Initial release hold · December 14

[PlaybookNoReply’s deployment approval](https://github.com/sgwalton87/playbook-platform/pull/355#issuecomment-7704062107) requires retention safeguards and signed-in functional verification. Vercel reported production at `f867df0`. The local release candidate `4a75a62` contains only the 12 files changed in [576151f](https://github.com/sgwalton87/playbook-platform/commit/576151ff610f4c5c24b80ecab4fb4534d52adbf4). The 37 other file differences were excluded. Seven focused tests and the local production build passed with the production dependency set. The build generated all 219 static pages.

A read-only production metadata check found the graph tables and learner predicate. The new command and history tables were absent. No production migration or publication was performed.

An isolated PostgreSQL fixture created two synthetic profiles and a claim naming the second as verifier. Deleting that verifier profile left two event rows containing the verifier identifier. Deleting the achievement removed both rows. This establishes current behavior only. Confirm whether it matches an approved retention policy or review a change that removes the identifiers. Verify authenticated summary saves and reloads through the real API before release. The earlier component harness replaced authentication and transport.

## Follow-up evidence

[Codex follow-up #356](https://github.com/sgwalton87/playbook-platform/pull/356/files) · [3c2c74f](https://github.com/sgwalton87/playbook-platform/commit/3c2c74f19156bd924680b197f40f561f7bed6152) · [Six successful checks](https://github.com/sgwalton87/playbook-platform/pull/356/checks)

- The [retention regression](https://github.com/sgwalton87/playbook-platform/blob/3c2c74f/tests/unit/application-workspace/record-claim-retention.test.ts) reproduces orphaned references before migration. After migration a deleted verifier has zero retained identifiers, the separate actor remains until deletion, and the withdrawal history survives until the achievement is removed.
- [Isolated profile recovery](https://github.com/sgwalton87/playbook-platform/actions/runs/49323067886/job/151771384779) ran the [authenticated Scholar test](https://github.com/sgwalton87/playbook-platform/blob/3c2c74f/tests/acceptance/profile-recovery-roundtrip.spec.ts#L306) as Chromium test 17 of 34. All 34 passed. The test checked anonymous and wrong-owner denials, signed in through the app, reviewed a draft, confirmed it, read the saved text after reload, parsed the actual export and removed the summary through the API. This used disposable accounts in the GitHub runner. The separate manual trusted localhost workflow and archive were skipped.
- [CI](https://github.com/sgwalton87/playbook-platform/actions/runs/49323068111) passed 1,211 tests across 284 files. [Database certification](https://github.com/sgwalton87/playbook-platform/actions/runs/49323068047) passed.
- A local release candidate based on f867df0 included only the 15 files from #355 and #356, excluding 37 unrelated differences. Its production build and eight focused tests passed. PBOS replayed verifier deletion and the component workflow at 375 and 1280 px on that candidate. The authenticated GitHub job ran on the PR branch.

The original deployment approval covered #355 only. No production migration, deployment or scheduler activation occurred. This addresses physical profile deletion. Time-based retention, authoritative verification and wider mission acceptance remain separate.

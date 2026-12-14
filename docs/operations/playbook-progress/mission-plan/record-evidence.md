# Scholar Record · Partial implementation for missions 1–9

[Merged #355](https://github.com/sgwalton87/playbook-platform/pull/355) · [Tested Playbook revision](https://github.com/sgwalton87/playbook-platform/commit/8e8a5c180eee4fb39a31eb7639be5ad9295c69dc) · [Per-mission gaps](https://github.com/sgwalton87/playbook-platform/blob/8e8a5c180eee4fb39a31eb7639be5ad9295c69dc/docs/RECORD_WAVE_ONE.md) · [Checks](https://github.com/sgwalton87/playbook-platform/pull/355/checks)

Codex wrote the draft. PBOS ran a local verification script on demand. The scheduler stayed off. These are sample records in an isolated component, with no production accounts or hosted writes.

| Chromium width | Proposal left saved data unchanged | Confirm and reload | Read downloaded JSON | Remove and reload |
|---|---|---|---|---|
| [375 px](record-375.png) | Passed | Passed | Passed | Passed |
| [1280 px](record-1280.png) | Passed | Passed | Passed | Passed |

The browser exercised the actual SummaryReview component. The local transport passed requests to PostgreSQL through PGlite, using the graph migration, learner eligibility predicate and summary migration. Each run observed exactly two writes. After reload the JSON contained only version, saved text and revision. The second reload showed an empty summary.

The harness substitutes identity and HTTP transport. The route has a separate mocked-client test. Neither test proves hosted sign-in or certification of the full application. Independent issuer authorization, retention policy and signed-in acceptance remain open.

## Repeat locally

Use a trusted Playbook checkout at the revision above with dependencies installed. Run from the PBOS-CORE root with Chromium already installed. Omit CHROMIUM_PATH if Playwright manages Chromium.

```sh
CHROMIUM_PATH=/usr/bin/chromium node scripts/genesis-local/record-check.mjs ../playbook-platform ./record-evidence
```

In the Playbook checkout run `npm test -- record-summary` to exercise the seven component, adapter, API and database tests.

## GitHub evidence for 8e8a5c1

Six checks passed. [CI and dependency audit](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066481), [public browser QA](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066493), [database replay](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066478), [marketplace boundary](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066459) and [isolated profile recovery](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066515) succeeded. The last job passed onboarding persistence and mobile and tablet journeys for 15 roles. Trusted localhost Scholar QA and archive were skipped. PlaybookNoReply approved the reviewed commit. GitHub merged it as 576151f.

## Release hold · December 14

[PlaybookNoReply’s deployment approval](https://github.com/sgwalton87/playbook-platform/pull/355#issuecomment-7704062107) requires retention safeguards and signed-in functional verification. Vercel reported production at `f867df0`. The local release candidate `4a75a62` contains only the 12 files changed in [576151f](https://github.com/sgwalton87/playbook-platform/commit/576151ff610f4c5c24b80ecab4fb4534d52adbf4). The 37 other file differences were excluded. Seven focused tests and the local production build passed with the production dependency set. The build generated all 219 static pages.

A read-only production metadata check found the graph tables and learner predicate. The new command and history tables were absent. No production migration or publication was performed.

An isolated PostgreSQL fixture created two synthetic profiles and a claim naming the second as verifier. Deleting that verifier profile left two event rows containing the verifier identifier. Deleting the achievement removed both rows. This establishes current behavior only. Confirm whether it matches an approved retention policy or review a change that removes the identifiers. Verify authenticated summary saves and reloads through the real API before release. The earlier component harness replaced authentication and transport.

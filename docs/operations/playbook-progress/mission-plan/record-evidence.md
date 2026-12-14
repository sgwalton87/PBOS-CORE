# Scholar Record · Partial implementation for missions 1–9

[Draft #355](https://github.com/sgwalton87/playbook-platform/pull/355) · [Tested Playbook revision](https://github.com/sgwalton87/playbook-platform/commit/8e8a5c180eee4fb39a31eb7639be5ad9295c69dc) · [Per-mission gaps](https://github.com/sgwalton87/playbook-platform/blob/8e8a5c180eee4fb39a31eb7639be5ad9295c69dc/docs/RECORD_WAVE_ONE.md) · [Checks](https://github.com/sgwalton87/playbook-platform/pull/355/checks)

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

Six checks passed. [CI and dependency audit](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066481), [public browser QA](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066493), [database replay](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066478), [marketplace boundary](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066459) and [isolated profile recovery](https://github.com/sgwalton87/playbook-platform/actions/runs/49240066515) succeeded. The last job passed onboarding persistence and mobile and tablet journeys for 15 roles. Trusted localhost Scholar QA and archive were skipped. Independent review is pending.

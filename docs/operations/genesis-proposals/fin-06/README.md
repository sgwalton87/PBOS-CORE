# Scenario Lab · scholarship estimate explanation

[Worker revision](https://github.com/sgwalton87/PBOS-CORE/tree/9b4de1eefe4384db4fc29af2202ff26f12155391/scripts/genesis-local) · [Proposal](proposal-1.json) · [Phone](check-1-390.png) · [Desktop](check-1-1100.png)

The cloud workspace ran an explicitly started draft cycle using local Qwen weights and the existing Genesis planning queue and GitHub gateway. The published scheduled worker remains pinned to its earlier revision. No scheduled event was simulated.

## Scope

The worker scanned 36 eligible functional requirements after excluding prior work. The new strategy prioritizes scenario explanations over checklists. Only FIN-06 matched that strategy, so the model had one scenario choice. I supplied the selection logic, allowed fields, safety requirements and behavior tests. The model produced the complete JSX panel, including its wording and live field bindings. It does not alter the existing calculations. Expert validation and the broader FIN-06 governance work remain outstanding.

## Automatic correction

The [first draft](proposal-0.json) showed the scenario name only in the summary. Chromium [rejected it](failure-0.json) because the expanded paragraphs did not contain both the active scenario title and estimate. The model rewrote the panel without a manual correction. The worker exercised each existing button at 390 and 1100 pixels in an isolated component bundle without global styling, comparing both values and checking collapse and reopen. These tests establish consistency with displayed metrics. They do not establish the accuracy of a financial projection.

## Verification

From Playbook with both Git commits available, run Node with the absolute path to verify.mjs. It verifies the page against the model output, the base commit, branch deployment exclusion and changed paths. See [run record](run.json), [checks](checks.txt) and [GitHub confirmation](confirmed.json). The logs are operator-collected evidence.

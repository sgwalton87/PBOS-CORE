# CAR-05 · Career goal and evidence labels

[Merged PR #353](https://github.com/sgwalton87/playbook-platform/pull/353/files) is a partial implementation. When someone chooses a career, the screen and exported goal describe an aspiration and distinguish a plan to gather evidence from a verified credential. No records or credentials are written.

The operator started the original PBOS worker on Playbook 3484a0c after adding a CAR-05 adapter. The worker selected one compatible task from the plan. [Model output](feature.json) shows exactly what the local model supplied. The [adapter](../../../../scripts/genesis-local/aspiration.mjs) constrained and inserted the expression and wording. The worker opened the draft. This run provides no evidence of unattended scheduling or general code generation across all 43 missions.

[Selected task](inbox.json) · [Publish receipt and file digest](receipt.json) · [Phone](career-aspiration-390.png) · [Desktop](career-aspiration-1100.png)

The local run passed 1,180 tests across 279 files and generated 218 static pages. Lint reported six warnings and zero errors. Both browser sizes exercised the evidence states, undo and the downloaded file with sample data. The published page source SHA-256 matched the receipt. Signed-in checks on PR #318 target the earlier comparison, so they cannot certify this draft. CAR-05 still needs permission-aware credential links and revocation behavior.

## Merge verification · December 14, 2026

[QA repair #318](https://github.com/sgwalton87/playbook-platform/pull/318) merged as 1d73faf. The first mobile run lost the Employer connection. [Attempt 2](https://github.com/sgwalton87/playbook-platform/actions/runs/49230596302/attempts/2) passed the desktop, mobile and tablet journeys on b16d15f, including the signed-in Scholar file check. The separately dispatched trusted Scholar job was skipped. No production accounts were created.

[Feature merge 5e29c88](https://github.com/sgwalton87/playbook-platform/commit/5e29c8815a0162ed17a56bcc25496f5a8a0a2ea9) changed only app/journey/page.tsx. The file matched the receipt and the full tree matched the expected combined tree. Production still reported 7bcf9ff. The [delivery plan](../../playbook-progress/mission-plan/README.md) still has 43 eligible missions after both merges.

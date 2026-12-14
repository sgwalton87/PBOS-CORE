# CAR-05 · Career goal and evidence labels

[Draft #353](https://github.com/sgwalton87/playbook-platform/pull/353/files) is a partial implementation. When someone chooses a career, the screen and exported goal describe an aspiration and distinguish a plan to gather evidence from a verified credential. No records or credentials are written.

The operator started the original PBOS worker on Playbook 3484a0c after adding a CAR-05 adapter. The worker selected one compatible task from the plan. [Model output](feature.json) shows exactly what the local model supplied. The [adapter](../../../../scripts/genesis-local/aspiration.mjs) constrained and inserted the expression and wording. The worker opened the draft. This run provides no evidence of unattended scheduling or general code generation across all 43 missions.

[Selected task](inbox.json) · [Publish receipt and file digest](receipt.json) · [Phone](career-aspiration-390.png) · [Desktop](career-aspiration-1100.png)

The local run passed 1,180 tests across 279 files and generated 218 static pages. Lint reported six warnings and zero errors. Both browser sizes exercised the evidence states, undo and the downloaded file with sample data. The published page source SHA-256 matched the receipt. Signed-in checks on PR #318 target the earlier comparison, so they cannot certify this draft. CAR-05 still needs permission-aware credential links and revocation behavior.

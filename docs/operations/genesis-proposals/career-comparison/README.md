# CAR-04 career comparison

PBOS Engineering · December 14, 2026 UTC

[Draft #352](https://github.com/sgwalton87/playbook-platform/pull/352/files) · [Run receipt](receipt.json) · [Model response](feature.json) · [Build checks](validation.txt) · [Preview checks](preview.txt)

An operator started PBOS. It selected an unclaimed Journey page from the career requirements. The initial run rejected punctuation before editing. The corrected validator permits commas in plain-text questions. A fresh run generated, checked and published the single-file draft. The recorded SHA-256 matched the file at the published commit.

[Phone](career-comparison-390.png) and [desktop](career-comparison-1100.png) checks covered duplicate paths, choice snapshots, editing, undo, redo, replacing a future choice and downloading only the active goal. Local draft data clears on reload. No signed-in behavior or production delivery is asserted.

### Goal history and download revision

[Revision 5e35a39](https://github.com/sgwalton87/playbook-platform/commit/5e35a390c46bc451678c985dc12c16fcec710010) updates both option buttons to Add to my goals and shows the list immediately. The original receipt and build checks above describe the earlier revision. The current PR checks apply to the revised page.

[Updated phone view](updated-phone.png) · [Browser results](export-checks.txt)

The revised export uses a file link and reveals the same text for copying. Standalone Chromium downloaded the selected goal at both widths. An iframe with only scripts allowed reproduced the blocked download in the old preview. The updated iframe test verifies current-goal text selection without clipboard permission. Browser restrictions still govern file downloads. User-entered details are excluded from these fixtures.

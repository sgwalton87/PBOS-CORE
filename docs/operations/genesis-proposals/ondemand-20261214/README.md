# Three Playbook drafts from two on-demand PBOS runs

PBOS Engineering · December 14, 2026 UTC

An operator started each command with draft publication enabled. The original local model ran on CPU. The worker selected unclaimed tasks, constrained model output to known component templates, checked each view in Chromium and ran lint, tests and the application build. It rechecked main and open paths before publishing one file per draft. All three file hashes matched their Git commit contents. No timer, production deployment or signed-in session was used.

| Run | Drafts | Evidence |
| --- | --- | --- |
| [Recommendation worker](https://github.com/sgwalton87/PBOS-CORE/commit/09cab576ae17d59485cd2e73f1ed374c122cbd42) | [Network #349](https://github.com/sgwalton87/playbook-platform/pull/349) and [Role #350](https://github.com/sgwalton87/playbook-platform/pull/350) | [Receipt](run-1.json) and [combined validation](validation-1.txt) |
| [Résumé worker](https://github.com/sgwalton87/PBOS-CORE/commit/a715ae4f6eedc32bf1e1955ad4765c0ec67b61fe) | [Editor #351](https://github.com/sgwalton87/playbook-platform/pull/351) | [Receipt](run-2.json) and [validation](validation-2.txt) |

The [preview checks](preview-checks.txt) cover 11 views at two widths using isolated records. The screenshots use sample input. ARCH-08 and RES-04 remain partial. Decisions reset, the network view uses demo data, and résumé content is unverified and local. The on-demand selector had no further matching unclaimed tasks after these drafts.

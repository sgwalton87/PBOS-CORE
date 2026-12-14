# First nine missions · December 14, 2026

**0 complete · 9 in progress.** Each mission covers a platform requirement. Each row below describes the part shipped in [#355 and #356](record-evidence.md), then the remaining work. The plan's “Eligible” label means that PBOS can consider the mission. It does not certify completion.

| Order | Mission | Shipped | Remaining acceptance work |
|---|---|---|---|
| 1 | PHASE-01 · Identity | The Record handles logout and account switches. | Confirm account recovery, expired links and the full private-route checklist. |
| 2 | ARCH-10 · Permissions | Record summary ownership checks in the app and database. | Compare app and database reads and writes for the full set of roles and resources. |
| 3 | ARCH-02 · Data sharing | Compass and résumé field filters are in the source. | Connect the filters at every relevant engine boundary and verify immediate loss of access after revocation. |
| 4 | CSR-04 · Scholar Record | A versioned course representation preserves unknown values. | Convert the remaining sources and verify full, partial and empty records. |
| 5 | ARCH-03 · Suggestions | Review, edit or dismiss a summary correction. | Apply the same controls to generated suggestions and verify no silent changes to facts. |
| 6 | ARCH-05 · Validated updates | Summary corrections check ownership and revision. Signed-in reload passed in isolation. | Cover the other profile and achievement writes and verify concurrent edits. |
| 7 | CSR-05 · Consent and retries | Summary saves record consent and reject conflicting retries. | Apply the same contract to other writes, including simultaneous submissions. |
| 8 | ARCH-09 · Verification | Claim history records withdrawals and clears deleted profile identifiers. | Restrict verification to authorized issuers and remove revoked trust from all consumers. |
| 9 | CSR-06 · Export and deletion | Summary export and removal, link controls and deletion safeguards. | Complete portability and retention coverage. [#358](https://github.com/sgwalton87/playbook-platform/pull/358) is a separate proposal for searchable achievement downloads. |

[Community Partner document resubmission](../partner-documents/README.md) is a separate onboarding repair. It does not close a Scholar Record mission. [Full 43-mission plan and completion rules](README.md).

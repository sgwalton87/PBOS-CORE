# Career Paths and résumé reminders · December 14, 2026

[Combined release approval](https://github.com/sgwalton87/playbook-platform/pull/354#issuecomment-7691233965) · [Two-file comparison](https://github.com/sgwalton87/playbook-platform/compare/7bcf9ff129e313300e47c5514947ef05decae036...f867df0f4a3b4a921516b03cc2cf2f594a3ab26e) · [Approved commits, merges and file hashes](matches.json)

- [#353](https://github.com/sgwalton87/playbook-platform/pull/353) adds a notice distinguishing a [career goal](https://app.playbookseriesinc.org/journey) from a verified skill. The notice follows goal selection, undo and export. CAR-05 still needs links to authorized credentials and revocation handling.
- [#354](https://github.com/sgwalton87/playbook-platform/pull/354) reminds students to verify numbers in included [résumé sections](https://app.playbookseriesinc.org/opportunity-toolkit). Dates can trigger it. It does not check the accuracy of a claim or alter the download. RES-06 still needs evidence tracing and safeguards against invented metrics.

The release starts at production 7bcf9ff. Both files match their approved PRs and merged main. The other 37 changed files on main are excluded. Authentication, database permissions, data storage and infrastructure are unchanged. The Playbook team can use Vercel Instant Rollback to [the previous READY deployment](https://vercel.com/pbos-genesis/the-playbook/GyApwfsaX9e13wx9GJWEgbRRRKKy) and check that the live version returns to 7bcf9ff. No database reversal is required.

## Production verification

At 07:44 UTC the [version endpoint](https://app.playbookseriesinc.org/api/deployment) returned f867df0f4a3b4a921516b03cc2cf2f594a3ab26e on three consecutive reads. Both pages identified [the same READY Vercel deployment](https://vercel.com/pbos-genesis/the-playbook/BuUhQE6aBoq6DUfbZAXQ7BHeZWFq). [Live bundle URLs, control text, timestamps and SHA-256 hashes](assets.json) establish code delivery.

[Local combined validation](validation.txt) passed. Lint recorded six warnings and zero errors. The two browser sizes used sample data. [Signed-out checks](signed-out.txt) reached login on both pages. Signed-in production behavior remains unverified. No production accounts or records were created for testing.

The Vercel billing report showed $14.00 billed before and after this release. Effective usage moved from $15.32 to $15.35 across the account. Metering may lag. No plan or infrastructure was added. The release was operator initiated and the scheduler remained disabled.

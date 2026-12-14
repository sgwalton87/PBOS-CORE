# Playbook student tools · December 14, 2026

[Independent release approval](https://github.com/sgwalton87/playbook-platform/pull/352#pullrequestreview-6325807308) covers six UI changes. [Source comparison](https://github.com/sgwalton87/playbook-platform/compare/ba5d9cdffa87acbd57a6fd861e982ae7889922f2...7bcf9ff129e313300e47c5514947ef05decae036) isolates those six files from other main changes.

| PR | Screen | Change |
|---|---|---|
| [346](https://github.com/sgwalton87/playbook-platform/pull/346) | [Albums](https://app.playbookseriesinc.org/albums) | Filter photo albums |
| [347](https://github.com/sgwalton87/playbook-platform/pull/347) | [Recruiting](https://app.playbookseriesinc.org/recruiting) | Filter recruiting targets |
| [349](https://github.com/sgwalton87/playbook-platform/pull/349) | [Network](https://app.playbookseriesinc.org/network-intelligence) | Select and undo a recommendation using demo data |
| [350](https://github.com/sgwalton87/playbook-platform/pull/350) | [Roles](https://app.playbookseriesinc.org/role-intelligence) | Choose and undo a role recommendation |
| [351](https://github.com/sgwalton87/playbook-platform/pull/351) | [Opportunity toolkit](https://app.playbookseriesinc.org/opportunity-toolkit) | Edit and download a résumé draft |
| [352](https://github.com/sgwalton87/playbook-platform/pull/352) | [Journey](https://app.playbookseriesinc.org/journey) | Compare careers, add a goal, undo, download or copy the goal |

No database, authentication, API, permission, hosting plan or environment changes. The six files introduce no remote writes. Choices in these tools do not establish durable account storage. Browser checks used sample records at 390 and 1100 pixels. The Career Paths check compared the downloaded file with the current goal and excluded superseded text. Signed-in end-to-end testing was skipped on the PRs.

## Recovery

The existing Playbook Vercel team manages the production project. Monitor the live domain and check deployment logs for failures. If a regression occurs, use Instant Rollback on [the preceding READY production deployment](https://vercel.com/pbos-genesis/the-playbook/547DHFq4KVJ9WRzaqSBNV8yuLRBR) and verify the domain serves ba5d9cd again. No database reversal is required.

## Production verification

At 06:48 UTC, [the live version endpoint](https://app.playbookseriesinc.org/api/deployment) returned 7bcf9ff129e313300e47c5514947ef05decae036. [Vercel](https://vercel.com/pbos-genesis/the-playbook/GyApwfsaX9e13wx9GJWEgbRRRKKy) reported READY. Each of the six pages identified that deployment. [Production asset evidence](assets.json) records the exact public JavaScript URLs, SHA-256 hashes, control text and timestamps.

[Merge evidence](merges.json) records the GitHub PR checks and approved files. Each file matched its approved head, squash merge, merged main 3484a0c and published source byte for byte. The explicitly authorized isolated release excluded 26 unrelated file differences on main. [Combined validation](validation.txt) passed with six lint warnings and zero errors. [Signed-out browser checks](signed-out.txt) reached login for every page.

[Main QA](https://github.com/sgwalton87/playbook-platform/actions/runs/49229624331) passed public browser checks. Trusted role testing stopped at the localhost configuration guard before running any journeys, as on [prior main](https://github.com/sgwalton87/playbook-platform/actions/runs/49217887424). Signed-in interactions, including downloading from a real user session, remain unverified. Embedded previews offer copyable text. Standalone browsers have a download button.

The existing Vercel billing report showed $14 billed both before and immediately after publication. Usage reporting may lag. The release was operator initiated. Scheduled builds remain disabled.

# Six Playbook features delivered on December 14, 2026 UTC

The live domain [app.playbookseriesinc.org](https://app.playbookseriesinc.org) served Vercel production deployment [dpl_547DHFq4KVJ9WRzaqSBNV8yuLRBR](https://vercel.com/pbos-genesis/the-playbook/547DHFq4KVJ9WRzaqSBNV8yuLRBR) during verification. [Production source](https://github.com/sgwalton87/playbook-platform/commit/ba5d9cdffa87acbd57a6fd861e982ae7889922f2) starts from the previous live build f51237265f54ee5100d01e1ca3cd7c42a2f779f6 and includes only the approved feature files, their tests and the shared preview exclusion. Unrelated changes on main were excluded. Previous deployment for rollback was dpl_7NqshfrccQWrCamTkgXWVsdSRucC.

[Approved heads, successful checks, merge commits and paths](merges.json) · [Release build and unit tests](validation.txt) · [Live JavaScript URLs, observed strings, timestamps and SHA-256 hashes](assets.json) · [Signed-out browser results](signed-out.txt) · [Anonymous API responses](api.json)

| Merged PR | Live page | Code verified on live domain |
|---|---|---|
| [336](https://github.com/sgwalton87/playbook-platform/pull/336) | [Badges](https://app.playbookseriesinc.org/badges) | Search Badges and Clear search |
| [337](https://github.com/sgwalton87/playbook-platform/pull/337) | [Certificates](https://app.playbookseriesinc.org/certificates) | Search Certificates and Clear search |
| [338](https://github.com/sgwalton87/playbook-platform/pull/338) | [Community Events](https://app.playbookseriesinc.org/community-events) | Search Events and Clear search |
| [340](https://github.com/sgwalton87/playbook-platform/pull/340) | [Store](https://app.playbookseriesinc.org/store) | In-stock and affordable items |
| [341](https://github.com/sgwalton87/playbook-platform/pull/341) | [Mentorship](https://app.playbookseriesinc.org/mentorship) | Circles with available seats |
| [342](https://github.com/sgwalton87/playbook-platform/pull/342) | [Events](https://app.playbookseriesinc.org/events) | Events with spare capacity |

All twelve application and test files matched across the approved PR heads, the individual squash merges, the merged main snapshot and the production source. Each live HTML response identified the deployment above. Each linked application bundle contained the recorded controls. Download the listed asset URLs and compare SHA-256 digests to reproduce the asset check.

Signed-out Chromium with curl HTTPS transport reached login on each route. All three anonymous API reads returned 401. Controls were exercised at 390 and 1100 pixels using fixture data locally. Authenticated production interactions were not exercised. No purchase, membership, RSVP or other live data write was performed.

This was an operator-driven release after independent approvals. See [hourly worker runs](https://github.com/sgwalton87/playbook-platform/actions/workflows/pbos-queue.yml?query=event%3Aschedule) for separate evidence of scheduling.

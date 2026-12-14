# Playbook availability features

Playbook OS Engineering · December 14, 2026 · [Runtime source](https://github.com/sgwalton87/PBOS-CORE/tree/c6ce488bce6fe0566f4d4d8af5606a5c1335b6e5/scripts/genesis-local) · [Scheduler change](https://github.com/sgwalton87/playbook-platform/pull/343)

The scanner follows literal requests from client pages to authenticated list handlers. It finds screens that render inventory and prices or capacity and occupancy without an availability-only control. This is a narrow engineering heuristic. It does not certify requirements or determine eligibility.

| Draft | Discovered contract | Model response | File hashes and checks | Browser |
|---|---|---|---|---|
| [340 · Rewards](https://github.com/sgwalton87/playbook-platform/pull/340/files) | [Stock and coin balance](store/inbox.json) | [Predicate](store/feature.json) | [Results](store/run.txt) | [Phone](store/availability-store-390.png) · [Desktop](store/availability-store-1100.png) |
| [341 · Mentorship](https://github.com/sgwalton87/playbook-platform/pull/341/files) | [Circle seats](mentorship/inbox.json) | [Predicate](mentorship/feature.json) | [Results](mentorship/run.txt) | [Phone](mentorship/availability-mentorship-390.png) · [Desktop](mentorship/availability-mentorship-1100.png) |
| [342 · Events](https://github.com/sgwalton87/playbook-platform/pull/342/files) | [Capacity with unlimited events](events/inbox.json) | [Predicate](events/feature.json) | [Results](events/run.txt) | [Phone](events/availability-events-390.png) · [Desktop](events/availability-events-1100.png) |

The operator started three CPU jobs in a cloud workspace at 04:12:09 UTC. Model prompts began at 04:12:39. The model supplied labels and server comparisons. The runtime supplied integration with the existing GET, the checkbox, tests and validation. The operator opened drafts between 04:16:58 and 04:17:05. Those timestamps describe one assisted batch. They do not demonstrate recurring hourly throughput or unattended publication.

Each draft passed its own production build, changed-file lint and four API tests. The browser harness bundled the actual handler against an isolated data provider, then fed its returned JSON to the actual page. It exercised mixed and unavailable rows at two widths. No live account, reservation, membership or purchase was used. The checkouts preserved the original write handlers. Availability is a snapshot.

A separate integration checkout reproduced all nine changed files from the recorded inputs. [Combined validation](combined.txt) covers 1,178 passing tests and 218 generated pages.

[GitHub setup run](https://github.com/sgwalton87/playbook-platform/actions/runs/49211086048) ran the planner again against main. The three availability jobs and the existing Albums job started together at 04:16:30 UTC. The setup event cannot open PRs. View the run for the independent job results. No production deployment is part of this workflow.

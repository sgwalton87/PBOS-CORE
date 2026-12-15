# Mission 001 disposable Cloud Storage verification proposal

**Design only. No authorization to provision, grant, execute or pay.** The [independent decision](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7660186353) requires separate scoped approval. The [loopback traces](https://github.com/sgwalton87/PBOS-CORE/actions/runs/49027150675/artifacts/16638504604) remain emulator evidence.

## Proposed scope

Use an administrator-controlled disposable project isolated from PBOS staging and production. Proposed literal identifiers below are unprovisioned and availability is unknown. Reject collisions. Any substitution requires an amended scope.

- Project `mb03-fixture-19c6716`, single regional Standard bucket `mb03-fixture-19c6716-usw1` in us-west1.
- Dedicated writer `fixture-writer@mb03-fixture-19c6716.iam.gserviceaccount.com` and observer `fixture-reader@mb03-fixture-19c6716.iam.gserviceaccount.com`. No private keys. Use only an approved short-lived identity mechanism. No mission identity, credentials, real mission identifiers or data.
- Uniform bucket access, public access prevention, no versioning, soft delete, retention holds, replication, notifications or external destinations. Reject unapproved inherited grants and policy exceptions. Require independent review of all effective roles, group access, deny rules and boundary policies, and confirmation that neither identity can access protected resources. No cross-project access.
- Fixture administrator owns provisioning, cleanup and budget. Limit writer to object create and delete on the exact name `fixture-01/state.json` with no permission on `fixture-01/denied.json`. Observer gets only exact-object reads on those two names. No list, IAM mutation or bucket administration by either identity. Provision one bucket, two identities, one writer role and at most two conditional bucket bindings. Remove all during cleanup. No service enablement or changes outside this disposable project.
- Before approval, record actual project number, role definitions, conditional expressions, audit logging coverage, runner source and immutable digest, named operators, reviewer, approved time window and billing owner. Stop if any detail is unresolved.

## One bounded execution

Use the JSON API objects.insert media protocol. One sequence only. No retries or resumable sessions. Restrict synthetic bodies to 1 KiB per request. For each row the observer reads the exact object before and after, records identity, time, bucket, name, response code, generation, byte count, SHA-256 and provider correlation reference. Confirm the expected not-found reason for absence. Require correlated provider audit evidence of the actual principal, resource, operation and decision. A bare 403 is inconclusive.

| Order | Target | ifGenerationMatch | Expected outcome |
| --- | --- | --- | --- |
| 1 | state.json | 0 | Absent → 200, body A at generation G1 |
| 2 | state.json | 0 | 412, A and G1 unchanged despite attempted B |
| 3 | state.json | G1 | 200, body B at a distinct G2 |
| 4 | state.json | G1 | 412, B and G2 unchanged despite attempted C |
| 5 | denied.json | 0 | 403 with explicit CREATE denial, absent before and after |

Cap at five writer requests, ten observer reads, two administrator cleanup deletes with exact generation and two final absence checks. Allow one final bucket inventory for cleanup. Stop on ambiguous acknowledgment, missing correlation, unexpected response, time or cost limit, unexpected object, permission drift or evidence mismatch. Never retry or overwrite an unrecognized object. Quarantine and escalate any unresolved cleanup. The administrator removes only confirmed fixture objects, bindings, bucket, role, identities and disposable project under separate cleanup authority. An independent reviewer checks the deletion receipts, empty inventory and revoked access. Keep sanitized evidence outside the disposable project. No access tokens or session URLs in reports.

## Cost, time and evidence

Proposed maximum one hour from provisioning to teardown, 15 minutes for the observation and validation window. With at most 5 KiB uploaded, 12 exact reads and two persisted generations across the run, estimated Standard storage and request costs are under USD 0.01 at typical regional rates. This estimate excludes runner, logging, network and minimum charges. The billing owner must verify [current pricing](https://cloud.google.com/storage/pricing), existing logging arrangements and total estimated spend before a proposed USD 1 ceiling can be approved. No paid support subscription. A budget alert alone cannot enforce the cap. Do not proceed if cost cannot be bounded.

Only the five media behavior observations may be proposed for independent validation. The fixture cannot establish the 24 protected resource decisions. Do not insert synthetic rows into a provider packet or reuse expired rows. If authenticated observations cannot be collected in a common window, request a new evidence design. Do not widen the deadline. Gate A, trust installation, admission, custodian signing and dispatch require their own decisions.

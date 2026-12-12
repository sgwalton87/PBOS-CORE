# Mission 001 dispatch reservation

[Executive scope](https://github.com/sgwalton87/PBOS-CORE/issues/324#issuecomment-7660826454) · [Independent design decision](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7660975270)

This is undeployed database source for the first two controls. It has no callers or operational grants. No function attests Google identity or validates a signature. Treat caller-supplied values as untrusted until the responsible service independently authenticates them.

| Actor | Sole capability | Required evidence before calling |
|---|---|---|
| Issuer | Insert only signed, immutable input columns through a restricted service | Gate A, release pins, custody signature, expiry and separate dispatch decision bound to the same manifest |
| Launcher | reserve | Freshly re-read job, image and policy pins, live revocation check, approved cost, journal and operator checks |
| Provider observer | bind_execution | Exact launch operation linked to that reservation, authenticated resource, service account, actual image, generation, single task and zero retries |
| Controller | enter_once | Attested task identity matching that binding and current signed package |
| Emergency operator | revoke_attempt | Authenticated stop request |

Use separate roles with no owner inheritance, table updates, schema creation or cross-role execution. The owner needs SELECT on the original nonce column. No role may clear a reservation. Commit each transition before acting on its result. A null, false, error, timed-out commit or ambiguous response never permits another launch. Retain the original operation reference privately for read-only reconciliation.

The controller must remain inert until the observer binds the execution. Arrange the observer independently of task completion. Waiting for the launch operation to finish before binding would deadlock the task. If the authenticated execution cannot be correlated while the task is running, stop. Never select the most recent execution. Only the canonical project ID form and the current five-character execution suffix are accepted.

The existing [package](../../../pbos/tools/mb03-mission-package.ts) equates storage ID and nonce. The reservation UUID is separate. Leave atomic nonce consumption to the [existing admission path](../../../pbos/production-runtime/hosted-approved-mission.ts). A read of nonce absence does not lock that ledger. Disable alternate launch paths before activation. Never amend a spent nonce or reissue for this attempt.

After entry, revocation must also be enforced by the independent service before every effect. This schema alone cannot stop a running task. Remaining integration includes the signed A1 manifest, launcher and provider observer, startup gate, live fencing, independent operation enforcement, private receipt collection and reconciliation. Keep publication and dispatch disabled until reviewed.

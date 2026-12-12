# Mission 001 dispatch reservation

[Executive scope](https://github.com/sgwalton87/PBOS-CORE/issues/324#issuecomment-7660826454) · [Independent design decision](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7660975270)

This is undeployed database source for the first two controls. The protected rehearsal controller now calls the entry functions. No operational grants or schema changes have been applied. No function attests Google identity or validates a signature. Treat caller-supplied values as untrusted until the responsible service independently authenticates them.

| Actor | Sole capability | Required evidence before calling |
|---|---|---|
| Issuer | Insert only signed, immutable input columns through a restricted service | Gate A, release pins, custody signature, expiry and separate dispatch decision bound to the same manifest |
| Launcher | reserve | Freshly re-read job, image and policy pins, live revocation check, approved cost, journal and operator checks |
| Provider observer | bind_execution | Exact launch operation linked to that reservation, authenticated resource, service account, actual image, generation, single task and zero retries |
| Controller | binding_status, enter_once, entry_current | Attested task identity matching that binding and current signed package |
| Emergency operator | revoke_attempt | Authenticated stop request |

Use separate roles with no owner inheritance, table updates, schema creation or cross-role execution. The owner needs SELECT on the original nonce column. No role may clear a reservation. Commit each transition before acting on its result. A null, false, error, timed-out commit or ambiguous response never permits another launch. Retain the original operation reference privately for read-only reconciliation.

The controller must remain inert until the observer binds the execution. Arrange the observer independently of task completion. Waiting for the launch operation to finish before binding would deadlock the task. If the authenticated execution cannot be correlated while the task is running, stop. Never select the most recent execution. The observer supplies the canonical project ID path. SQL extracts the short execution name for the controller and storage slots. Publication receipts retain the full resource path. The suffix follows the existing controller rule of lowercase letters and digits within a 63-character name.

The existing [package](../../../pbos/tools/mb03-mission-package.ts) equates storage ID and nonce. The reservation UUID is separate. Leave atomic nonce consumption to the [existing admission path](../../../pbos/production-runtime/hosted-approved-mission.ts). A read of nonce absence does not lock that ledger. Disable alternate launch paths before activation. Never amend a spent nonce or reissue for this attempt.

The issuer must pin SHA-256 of the exact signed mission file bytes in package_sha alongside the approved manifest digest. The controller hashes the same buffer it parses. The digest of the manifest is obtained from the independent row after binding, avoiding a self-referential job environment variable. Read-only status polling waits up to 30 seconds or signed approval expiry, whichever comes first. Each database call has a four-second timeout. No entry retry is allowed. A late or ambiguous entry stays spent.

The controller checks the private entry capability at startup, lease acquisition, renewal, fence checks, nonce recording and evidence claim and publication checks. It does not include the capability in receipts. Cleanup retains the original lease release path.

After entry, revocation must also be enforced by the independent service before every effect. This schema alone cannot stop a running task. Remaining integration includes the signed A1 manifest, launcher and provider observer, independent operation enforcement, private receipt collection and reconciliation. Keep publication and dispatch disabled until reviewed.


The existing storage verifier still requires trusted keys and an independently issued exact slot. The controller cannot create that slot. A1 still needs the independent service that authenticates the final bytes and authorizes the exact destination under the signed rule. Do not issue a placeholder or use the direct upload method. Until this service is integrated, the entry changes alone cannot complete a rehearsal.

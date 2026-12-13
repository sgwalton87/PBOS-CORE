# A1 Cloud Run launcher and observer

The two roles use the same reviewed [executable](cloud-run-host.ts) in **separate processes and identities**. The controller receives neither host's DB role. These sources install no roles or grants and perform no provider call on import. Deployments and authority for the single RunJob remain separate release decisions.

## Inputs before a reservation

The immutable manifest bytes carry the exact attempt, mission ID and the following `runtime` fields. SHA-256 covers the entire file exactly as admitted by the [independent issuer](issuer.ts), including its other governance, budget, credential, storage and release fields. Re-serialization changes the digest.

| Field | Expected origin |
|---|---|
| `schema`, `job` | `pbos.mb03.a1.cloud-run.v1` and the reviewed project-ID v2 job name in staging/us-west1 |
| `jobUid`, `generation`, `etag`, `executionCount` | Fresh independently reviewed Job GET before this submission. The UID survives updates, generation identifies the desired configuration, etag guards the POST and count is the baseline |
| `image` | Approved immutable Artifact Registry controller image including its exact SHA-256 digest |
| `taskSha`, `jobTemplateSha` | SHA-256 of the complete respective v2 task and execution template objects serialized with [evidenceJson](../../../pbos/master-builder/remote-attestation.ts). Include typed values, arrays in their original order, mounts, secrets, args, env, metadata and security settings. Independently calculate from the reviewed release |
| `launcher`, `observer` | Two distinct approved managed staging service accounts. The execution creator must equal the launcher. The task uses the pinned controller service account |
| `launcherDbRole`, `observerDbRole` | Distinct restricted database logins for the released hosts |
| `validFrom`, `expires` | Unix milliseconds matching both admitted SQL timestamps exactly, up to 900 seconds apart |
| `mutationPolicy.serviceRevision` (outside `runtime`) | Independently reviewed revision name of the state/lock/journal relay. The launch host verifies its authenticated readiness response twice before the one send |

The DB URL comes only from the host's private `PBOS_A1_HOST_DATABASE_URL`. Pin the exact clean Neon branch, endpoint and database in [host-db.ts](host-db.ts). Only the matching metadata identity in `pbos-genesis-staging` supplies the Cloud Run OAuth bearer. Set IAM conditions and deployment boundaries independently. The local host caps use at the earlier of token expiry or manifest cutoff. Google-issued workload tokens may outlive the manifest; independent time-limited provider permissions and withdrawal are required at Gate A. The host never emits token values, database parameters, private references or raw provider bodies.

## Release wiring

Deploy the observer in advance under its own service identity. Authorize it to read the exact job, original RunJob operation and its exact execution. Authorize the launcher to read the job, invoke only RunJob without overrides, and call the exact private mutation-readiness service. Bind each host's secret and process to its own role. Disable alternate job launchers. Keep every admission and protected execution control in force. Verify the server actually supplies the reviewed v2 task shape and enforces the submitted etag. Determine whether an in-flight operation exposes the execution name and UID in time to admit the waiting task. These are deployment and provider evidence requirements.

Under separate authorization the role image entrypoints are:

```sh
node --import tsx scripts/mb03_review/a1/cloud-run-host.ts observe /run/a1/manifest.json
node --import tsx scripts/mb03_review/a1/cloud-run-host.ts launch /run/a1/manifest.json
```

The commands belong in their respective protected role environments. Start the independent observer and publisher before the launch host. The clean DB refuses reserve and begin-launch unless each role has signaled readiness for the same manifest within 15 seconds. The observer reads the live job and active admission before pulsing. Review IAM separately: a pulse establishes host liveness and local checks only. Some operation- and output-specific permissions can only be observed after the provider assigns the corresponding identity or object.

Both hosts get schema USAGE only and the exact SQL functions listed in `actorFunctions`; neither needs admission-table access or access to the protected runner. Install the [SQL](reservation.sql) under the restricted owner through the separate migration process. The issuer alone installs the signed row. Cap independent host run duration and outbound destinations in the release configuration.

## Interruption and reconciliation

* A successful launch process emits `operation-persisted`. The DB has committed the reservation, the one send transition, then the provider's operation reference. A terminal or errored first response records its reference and fails closed.
* A timeout with an unknown POST outcome leaves the reservation spent. If there is no retained operation reference, quarantine it for separate read-only provider reconciliation. Do not choose a job's most recent execution.
* An observer can restart against the intact DB. It reads only the original operation. For unfinished operations where identity metadata has not arrived, it re-reads within the signed deadline. The execution GET must independently match the linked name and UID, authorized creator, image, template, one task, parallelism one, zero retries and current job pins. SQL persists the execution name, UID and original creation time only if the timestamp follows the spent send. An already committed binding yields `binding-already-recorded` without another bind or dispatch.
* A denied or unknown response, withdrawn admission, expired deadline, changed job/configuration or mismatched identity stops the host. A reference already received from the single POST may still be attached once after withdrawal to preserve the forensic record. This never revives authority. Use the independent reader after expiry.
* The v2 API defines an execution resource's own generation. The observer binds to the source **job** generation, separately verifies the executed template, and compares immutable execution UID across both records. The observer tolerates the expected post-run execution-count increment and status etag change while still requiring the same job UID, desired generation and template. The historical GET observations were collected separately from this implementation. [Recorded observations on #324](https://github.com/sgwalton87/PBOS-CORE/issues/324#issuecomment-7661648759)

## Verification

Run focused fixture coverage with `node_modules/.bin/vitest run scripts/mb03_review/a1/cloud-run-host.test.ts`. With a fresh Unix-socket-only disposable PostgreSQL cluster and the locked fixture client, run:

```sh
export NODE_PATH="$PWD/scripts/mb03_review/a1/fixture/node_modules"
for scenario in bound lost revoked-after-post stale-observer unready-publisher wrong-state-relay terminal-lro predates-send; do
    node --import tsx scripts/mb03_review/a1/host-integration.cjs "$scenario" || exit 1
done
```

The scenarios exercise the real host, restricted database roles and durable transitions. Metadata, state readiness and Cloud Run HTTP responses are simulated. The suite makes zero Google Cloud requests. It measures no effective live permissions, deployment acceptance or mission delivery.

[RunJob API](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.jobs/run) · [Job fields](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.jobs) · [Execution fields](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.jobs.executions) · [Cloud Run service identity](https://docs.cloud.google.com/run/docs/securing/service-identity)

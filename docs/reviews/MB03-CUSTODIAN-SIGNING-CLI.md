# MB-03 custodian signing utility

`pbos/tools/mb03-sign-mission.ts` is a local-only utility. It never uploads,
copies, logs, or embeds private key material. The custodian supplies a path to
the already-approved encrypted-volume PEM, unlocks it locally, reviews the
full mission scope, and types `SIGN <mission-id>` for that mission only.

The utility uses the exact array serialization and verification contract in
`hosted-signed-mission-approval.ts`, generates a cryptographically secure UUID,
limits validity to 15 minutes, and verifies the resulting envelope with the
registered public key before printing JSON. It refuses symlinks, group/other
permissions, oversized files, unknown missions, and altered source/scope.

The utility does not activate keys, dispatch missions, or grant authority.
Signed envelopes must be transferred through the approved operator channel.

## Recovery of the interrupted Mission 001

From a reviewed Core checkout with locked dependencies installed, inspect the
candidate offline with `./node_modules/.bin/tsx pbos/tools/mb03-sign-mission.ts --preview-plan-ready`.
This prints the interrupted run and original attempt, state and lock generations,
source, publication base, target, scope digest and public-key pin. Preview reads
no key, creates no nonce and starts no approval window.

Before requesting a signature, the protected readiness job can run
`--verify-recovery-package` with mission execution disabled. It checks the
existing checkpoint, journal, fence and consumed original nonce, authenticates
the historical package against the signature digest recorded on that run, and
compares its target preimage with the regular file at the verified GitHub base.
It requires the original mission input and the existing GitHub App installation
credential supplied by the host. Its receipt is `RECOVERY_PACKAGE_OBSERVED`.
This check exercises reads only. Live fenced handoff and publication require
their own verified controller integration.

Only after that integration, protected review and exact-scope authorization,
the custodian may use the local signer with `--recover-plan-ready` before the
ordinary four arguments. The custodian reviews the complete recovery scope and
enters the displayed run-specific confirmation. The recovered attempt uses a
distinct signature schema and nonce. Signing reads the registered public PEM
and the encrypted private PEM from the unlocked custody volume. Prompts go to
the terminal and only the signed package is written to standard output.


The signed controller accepts a separate `--recover-plan-ready` argument. A protected
deployment must pin its controller image and configure one task with zero retries.
Keep the historical mission input at its existing location. Deliver the fresh
signer output separately as `PBOS_RECOVERY_APPROVAL_JSON` through a protected
binding. The controller accepts only the reviewed Mission 001 run and publication base.

For draft publication the controller expects `PBOS_GITHUB_APP_WRITER_GRANT_JSON`
to contain the **unmodified GitHub installation-token issuance response** delivered
via a protected secret reference. The issuing custodian must explicitly scope the
token to repository ID `1273877600`, with Contents and Pull requests write and
Metadata read. The controller checks the returned permissions and expiry and
queries the token's live repository selection. The existing staging reader remains
read-only. Verify the separately approved writer provisioning before requesting
the short-lived recovery signature. Keep both binding values out of manifests,
workflow inputs, logs and review records.

The staging job is deployed without the short-lived writer grant. Verify the new
controller is Ready at generation 35 and that its execution count is still 29
before issuing a grant. The tokens for versions 1 and 2 were revoked. Under separate provisioning
approval, record the new enabled version and verify the GitHub grant has enough
lifetime for the entire recovery approval window. In a reviewed checkout, run
`python3 containers/mb03-controller/promote-recovery-image.py --render-writer-validation NUMBER`
with the actual version number. The command reads job metadata and renders a
validation-only Cloud Run v2 request containing its etag and a Secret Manager
reference. It never sends a run request. A protected caller must obtain provider
validation of the exact reference before asking the custodian to sign. If validation
fails, stop, revoke the token and disable its version. A dry run cannot verify
the payload or certify mission execution.

For a separately authorized execution, bind the same numbered reference in the
execution's container environment override alongside the protected recovery
approval. Recheck the job etag, grant validity and unchanged execution history.
Keep raw credentials out of overrides. Apply the existing revocation and version
disablement procedure after use or failure.
[Cloud Run execution overrides](https://docs.cloud.google.com/run/docs/reference/rest/v2/projects.locations.jobs/run)

Recovery consumes the new nonce once, transfers the exact pinned GCS lock, runs
the worker and publishes the acknowledged checkpoint output under one Neon fence.
A lost response or failed mutation requires read-only reconciliation of the existing
run, lock, journal, checkpoint and GitHub branch/PR before further action. The
returned draft and worker evidence still require independent verification and CI.

For an authorized writer-reference dry run, the protected caller invokes
`python3 containers/mb03-controller/validate-writer-reference.py NUMBER` once **in place
of** posting the rendered request itself. Capture stdout in the private check
receipt as it is emitted. The checker performs one validation-only POST and
read-only reconciliation. The initial JSON line records allowlisted comparisons
before looking up the operation. A matching metadata preview proves what the
provider echoed. Terminal success requires a completed operation with a matching
Execution response and unchanged job history. A lost response, missing fields,
404 or nonzero exit leaves the grant unusable for this gate. The caller must
revoke the token and disable its numbered version on failure, including timeout
or interruption. The checker has no GitHub credential or Secret Manager write
access requirement. Even a successful dry run does not test a live secret read.

### Writer access from the staging runtime

The version 3 dry run produced a matching configuration preview and an
inconclusive terminal result. Its token was revoked and its version disabled.
The independent runtime check uses the existing `pbos-mb03-playbook-readiness`
job and the signed controller's service account. It makes one metadata identity
GET and one authenticated GitHub repository-list GET. It checks the issuance
scope and sufficient remaining lifetime for a 15-minute recovery window. The
receipt establishes runtime authentication and visible repository selection.
A GitHub write, mission approval and successful draft publication each require
their own evidence.

For separate protected review, render
`infra/mb03/job.writer-readiness.review-only.yaml` with the reviewed immutable
controller image containing this command. Capture the current readiness job
configuration and generation for rollback, compare the complete replacement
and obtain approval for that exact manifest before changing the job. This
temporarily replaces the recovery-package readiness mode. The template omits
the disabled reader version, all permanent credentials and all state mounts.
Verify the deployed image, job identity, execution-disabled flag, zero retries,
and unchanged execution count before provisioning a fresh writer grant.

An authorized check is one **real readiness task** with only the numbered
Secret Manager reference for `PBOS_GITHUB_APP_WRITER_GRANT_JSON` in the
execution override. Supply no literal token or signed approval. Expect one new
readiness execution and zero new signed-job executions. Require task success
and a `RECOVERY_WRITER_GRANT_VERIFIED` receipt matching that exact execution
and source. On failure or an inconclusive result, revoke the grant and disable its numbered
version. Do not redispatch. Expiry and scope must still be rechecked at actual recovery.

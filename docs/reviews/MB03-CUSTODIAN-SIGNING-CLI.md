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
before issuing a grant. Versions 1–3 have been retired. Use the writer readiness check below before
asking for a recovery signature. The historical Cloud Run dry run remains
available for diagnostics. Its operation lookup is no longer a prerequisite
for this independently reviewed runtime check.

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

For historical reproduction of a separately authorized writer-reference dry run, the protected caller invokes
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

Use the existing protected publication of PR #200 from
`cdb8e5bb5a81b6200f727793a5fc6a873b6e60a6` in [run 46384516959](https://github.com/sgwalton87/PBOS-CORE/actions/runs/46384516959).
The original registry index is pinned at `sha256:52c21720ebd9486332ca7fa8e473b7ebb8d396a7e30fbb68ece39f6c09626e0e`. The
reviewed manifest targets its Linux AMD64 child `sha256:ec8eafc2befec568b77825fe88e0793b3c0dd82948ff1dddd621bf0bc5cad516`.
Manifest SHA-256: `4193f009fe11cd68e1f6742ac510546a50e28872bdb1d7737ecec6d831125de8`. Its bytes and the registry index are
verified before use. No second image publication is required.

Use **MB-03 Protected Cloud Run Controller Image** on main. Leave the
historical readiness and publication inputs blank. Both live actions use
the existing protected staging environment.

1. Set `writer_action=update` and `writer_manifest_sha256` to the approved digest.
   Leave `writer_secret_version` empty. This replaces only the existing readiness
   job, conditionally on generation 4 and four
   executions, and verifies generation 5 with the same count. Before the update it tests the protected caller’s permission
   to run with an override and read the resulting execution. It removes the retired
   reader binding and all mounts. The signed job must remain at generation 35 with
   29 executions. Preserve the previous manifest for a separately reviewed rollback.
2. After successful read-back and separate grant authorization, choose `writer_action=check`
   with the same manifest digest and the exact fresh numbered `writer_secret_version`.
   Only the Secret Manager reference goes in the override. The workflow makes one
   real request to the readiness job, with zero task retries. It verifies the execution
   identity, image, service account, environment, version, exit outcome, execution
   counts and the execution-specific `RECOVERY_WRITER_GRANT_VERIFIED` log receipt.
3. A lost response or incomplete receipt requires read-only reconciliation.
   For a known execution ID, the existing authorized observer can run
   `python3 containers/mb03-controller/writer-readiness.py inspect MANIFEST_SHA VERSION EXECUTION_ID`
   from the same reviewed checkout to read the task and receipt without creating a task
   or accessing the token. Follow the grant custodian's revocation and version disablement procedure. Never
   repeat the check based solely on a missing operation. A successful probe does
   not authorize a signed recovery or prove GitHub accepted a draft PR write.

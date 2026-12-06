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

## Identify the disposable rehearsal public key

From the reviewed Core checkout, run
`./node_modules/.bin/tsx pbos/tools/mb03-mission-package.ts --inspect-rehearsal-public-key`
with the path to the custodian's **rehearsal public PEM** as its sole argument.
This offline inspection checks the same key format and exclusions as the rehearsal
packager and prints the Ed25519 SPKI SHA-256 in the manifest's
`operatorPublicKeySha256` field. It starts no signing window. The independent
reviewer compares that digest with the fingerprint of the public key in the
specific numbered staging secret version proposed for the rehearsal.

`mb03-rehearsal-neon` is the database connection credential. The rehearsal
operator public key needs its own secret name and numbered version, separate
from the mission operator and provider keys already in staging. If the
dedicated key has not been staged, start with the public PEM from the
rehearsal custodian. Keep the private PEM in custody.

To bind the fingerprint to that version in the readiness manifest, save the
provider's metadata with only `name` and `state`. Use the full version resource
`projects/211508256780/secrets/<name>/versions/<number>` and verify its state is
`ENABLED`. Pair those metadata with the reviewed public PEM offline.

```sh
python3 -B containers/mb03-controller/rehearsal_manifest.py \
  --signed-job "$SIGNED_JOB_EXPORT" --inspect-operator-public-key "$REHEARSAL_PUBLIC_PEM" \
  --operator-key-version-metadata "$OPERATOR_KEY_VERSION_METADATA"
```

The reviewer independently verifies the PEM for the numbered version and
reproduces the returned `reviewSha256`. When rendering or verifying either
readiness manifest, pass the returned record with `--operator-key-review` and
the independently reviewed digest with `--reviewed-operator-key-review-sha`.
The readiness runtime checks the mounted PEM against the pinned fingerprint.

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
2. The generation-5 update already passed. The first writer check, execution
   `pbos-mb03-playbook-readiness-x47gl`, ended before task startup because version 4
   was disabled. Keep that execution as the baseline (readiness count 5, signed
   count 29). For a separately authorized check, dispatch from reviewed main with
   `writer_action=check`, the manifest digest above and the authorized next unused
   version number. Dispatch while the grant is still absent.

   On the App custodian's machine, from a clean checkout of the reviewed Core
   commit, run the following **after substituting the authorized run ID, full Core
   SHA and version number**. This is the local issuer for that already-dispatched
   run. It needs the custodian's authenticated GitHub and staging gcloud sessions.
   Keep the process online through cleanup.

   ```sh
   python3 containers/mb03-controller/writer_custodian.py "$RUN_ID" "$APPROVED_CORE_SHA" "$GRANT_VERSION"
   ```

   The issuer waits for PlaybookNoReply's protected approval and successful baseline
   inspection before opening the local App key. It verifies the installed repository,
   exact permissions, remaining lifetime and enabled version. Its only coordination
   write is a nonsecret confirmation on Core issue #95 identifying the run, SHA,
   attempt, version, manifest and expiration. The Actions job reads that confirmation,
   checks its author, freshness and scope, and rechecks the live baseline. Only then
   can it request one readiness task. Missing confirmation times out after five minutes
   with zero task requests. The broker and staging deployment identity need no new IAM.

   The issuer independently reads back the receipt, revokes the token, disables the
   numbered version and checks its state. A local exclusive marker prevents another
   mint for that version. If the local machine loses power or the add response is
   lost, reconcile GitHub and Secret Manager cleanup before proceeding. A timeout,
   failure or inconclusive result never authorizes a retry.
3. A lost response or incomplete receipt requires read-only reconciliation.
   For a known execution ID, the existing authorized observer can run
   `python3 containers/mb03-controller/writer-readiness.py inspect MANIFEST_SHA VERSION EXECUTION_ID`
   from the same reviewed checkout to read the task and receipt without creating a task
   or accessing the token. Follow the grant custodian's revocation and version disablement procedure. Never
   repeat the check based solely on a missing operation. A successful probe does
   not authorize a signed recovery or prove GitHub accepted a draft PR write.

### Paired handoff for the interrupted Mission 001

The protected signer rotation in [run 46466091550](https://github.com/sgwalton87/PBOS-CORE/actions/runs/46466091550) established generation 36 with 29 prior executions. The recovery input pins the effective Cloud Run job spec. Its recovery command consumes a fresh
writer grant and a fresh recovery approval in the same execution. The single-use
pair consists of the explicitly authorized writer version and recovery approval version 1.
Run 46482767320 consumed writer slot 6. Version numbers are permanent even after disablement.
Specify the same unused writer number (7 or later) in the dispatch and local command.
The protected job displays it to the reviewer and uses it for confirmation, task override
and execution read-back. Every earlier writer version must exist and be disabled.
If the slot or issuance marker already exists, close the attempt and reconcile. Neither the operator nor the reviewer
needs a live signature to review the workflow.

Before opening the protected run, the custodians can run this local check from the
exact reviewed checkout, with its locked dependencies and the replacement vault mounted:

    python3 containers/mb03-controller/recovery_custodian.py --preflight-only "$CORE_SHA" "$WRITER_VERSION" "$PRIVATE_PEM_PATH" "$PUBLIC_PEM_PATH"

This reads secret-version metadata, checks custodian permissions, verifies the public
fingerprint and signer preview, and checks for a previous local issuance marker.
It does not open a private key, mint a grant, sign, post a confirmation, or submit a task.
The live handoff repeats its own checks. If an inventory times out, reconcile metadata
and the issuance marker before any later handoff.

1. After separate live authorization, the owner dispatches the existing controller-image
   workflow on reviewed Core main with `writer_action=recover-mission-001` and
   `writer_manifest_sha256=adfb123dd93e3455332cd97260252d07cc5f3d7b72c9d671968bba9277efda88`.
   Set `writer_secret_version` to the exact separately authorized number. Leave unrelated inputs empty. The independent environment reviewer approves that
   particular recovery run. Dispatch and review alone cannot start the Cloud Run task.
2. On the clean reviewed checkout with locked dependencies installed, the App
   custodian starts the local command below. Supply the actual GitHub Actions run ID
   and full Core commit followed by the approved writer number. Viveca controls the encrypted
   volume and enters her own passphrase locally. The procedure requires both custodians
   to participate in the same trusted local session; never transfer a key for this purpose.

       python3 containers/mb03-controller/recovery_custodian.py "$RUN_ID" "$CORE_SHA" "$WRITER_VERSION" "$PRIVATE_PEM_PATH" "$PUBLIC_PEM_PATH"

3. The protected job reads the existing readiness receipt and verifies the signed
   job, execution history and caller permissions. The local issuer waits for that
   step and PlaybookNoReply's approval. It verifies the writer token's permissions,
   repository selection, tracked target, publication base and absence of a prior
   mission PR or branch before opening the signer. The trigger for the 15-minute
   clock is the signer's scope preview. Never pre-sign while waiting for review.
4. Viveca checks the recovery prompt. The owner then confirms the exact nonce for
   a single submission. The handoff publishes only nonsecret confirmation metadata
   on issue #95. Cloud Run receives two numbered secret references. The workflow
   re-reads the job and confirmation, requires at least 11 minutes of approval
   lifetime for the 10-minute task and checks that the writer outlives the approval.
   Provider startup time can vary. The controller enforces expiration throughout.
5. Keep the local helper open until cleanup. It revokes the writer grant and disables
   the created secret versions on ordinary success and failure. After power loss,
   an ambiguous add, a missing execution ID, or a failed cleanup, inspect the existing
   run, credential versions, lease, lock, journal and PR before any other action.
   No automatic retry. Task completion alone does not certify the mission; verify
   the execution-specific draft, receipts and exact-head CI independently.

## Prepare two disposable rehearsals

The lost-acknowledgment drill and the final full-chain rehearsal each need their
own Cloud Run execution, execution UID, attempt UUID, and draft PR. Both target
the same reviewed file and output bytes in the private disposable repository.
The signer and checkout workflow bind each new proposal to its attempt UUID,
using `pbos/rehearsal/<attempt>/ack-drill` or `pbos/rehearsal/<attempt>/full`
on `rehearsal/v2`. Historical receipts retain their original pins.

The staging read-back recorded these seeds and Neon bindings. Compare the
current generation and digest with the matching row before preparing each job
configuration. Both bindings use the isolated database `mb03_rehearsal_clean`
on branch `br-blue-thunder-arwow6zx`, compute `ep-crimson-hall-arwa9ba2`.
The reviewed database credential is `mb03-rehearsal-neon` version `1`.
The observed source-state pin was
`2f48068fc89fd278cf4f932ac4ea3cd9ec4e9e2990a330cf78d7551b33ccb47d`.
The record covers fixture setup. [Staging read-back](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7422163249)

| Attempt | UUID | GCS generation | Stored bytes and SHA-256 | Neon authority |
| --- | --- | --- | --- | --- |
| Lost-acknowledgment drill | `d9ca1596-d6ec-4c70-b1be-de6f0861bdd6` | `1796413006994507` | 664 / `438c1f2083b294701bfa26b1b7815779c5be1a7512be6f0ff6cd7dd165b8d236` | `842c89d7-3f5f-476b-a364-a83da5e7ed2d` |
| Final full-chain rehearsal | `fe459ed7-a16f-408f-b870-64db012dd8f0` | `1796336135773266` | 677 / `4f5883b268e6408d9e9070427400b6f88faddd147b27ade2203b624b36d0ddf4` | `e33dc788-dc62-4b86-a26a-21e54ac20d58` |

After an image-only rollout, verify the updated signed job export before
refreshing the dedicated rehearsal job. Use the reviewed preview JSON and its
original signed job and execution exports. The verifier accepts the protected
workflow's full preview JSON and checks its image digest and approval comment.

```sh
python3 -B containers/mb03-controller/successor_handoff.py \
  --verify-rehearsal-image-transition "$ROLLOUT_PREVIEW_JSON" "$REVIEWED_PLAN_SHA" \
  "$BEFORE_JOB_EXPORT" "$LATEST_SIGNED_EXECUTION_EXPORT" "$SIGNED_JOB_EXPORT" "$CONTROLLER_INDEX"
```

1. Obtain independent review of the dedicated rehearsal custodian's public
   key fingerprint and its exact numbered staging secret version. Use the
   public-key procedure above before preparing either signed package. Keep the
   private key in custody.
2. Render and verify the dedicated staging rehearsal job configuration
   separately for each UUID with `rehearsal_manifest.py`. Use its own seed
   receipt, seed bytes, and Neon authority. The job's state and evidence mounts
   must both resolve to that UUID's GCS prefixes. Changing the UUID in the
   execution environment leaves the mounted paths on the previous attempt. The
   renderer produces a read-only configuration for `--verify-rehearsal-bindings`.
   Keep the complete render output and set `REVIEWED_MANIFEST_SHA` to its
   independently reviewed `verification.manifestSha256`. For the existing job,
   set `BEFORE_REHEARSAL_JOB` to its current Cloud Run v1 export. Prepare the
   replacement and its digest locally.

   ```sh
   python3 -B containers/mb03-controller/rehearsal_readiness.py \
     --manifest "$READINESS_RENDER_OUTPUT" --reviewed-manifest-sha "$REVIEWED_MANIFEST_SHA" \
     --before-job-export "$BEFORE_REHEARSAL_JOB" > "$READINESS_UPDATE_REVIEW"
   jq -e '.replacement' "$READINESS_UPDATE_REVIEW" > "$READINESS_REPLACEMENT_JOB"
   ```

   Use that exact replacement body for a separately approved regional Cloud
   Run v1 `replaceJob` request. The body carries the reviewed `resourceVersion`.
   `gcloud run jobs replace` refreshes that value from the provider before
   writing. If the reviewed version changes, produce and review a fresh update.
   [Cloud Run v1 replaceJob](https://docs.cloud.google.com/run/docs/reference/rest/v1/namespaces.jobs/replaceJob) · [Google Cloud CLI implementation](https://github.com/google-cloud-sdk-unofficial/google-cloud-sdk/blob/master/lib/googlecloudsdk/command_lib/run/config_changes.py#L219-L241)

   Before running the bindings check, verify the updated job export from the
   provider. This checks the same job UID, one Ready generation advance, the
   reviewed configuration, and unchanged execution history.
   Compare `baselineBindingSha256` and `replacementSha256` in the result with
   the values in `READINESS_UPDATE_REVIEW`.

   ```sh
   python3 -B containers/mb03-controller/rehearsal_readiness.py \
     --manifest "$READINESS_RENDER_OUTPUT" --reviewed-manifest-sha "$REVIEWED_MANIFEST_SHA" \
     --before-job-export "$BEFORE_REHEARSAL_JOB" --after-job-export "$AFTER_REHEARSAL_JOB"
   ```

   After the readiness execution completes, set `READINESS_EXECUTION` to its full
   Cloud Run execution resource and verify it before seeking authorization for
   that attempt. Pass the complete render output or the extracted Job JSON as
   `READINESS_MANIFEST` and the independently reviewed manifest digest as
   `REVIEWED_MANIFEST_SHA`. The verifier reads the job, execution, and stdout
   marker without starting a new run. Allow up to 50 seconds for the marker
   to arrive in Cloud Logging after the execution completes.

   ```sh
   python3 -B containers/mb03-controller/rehearsal_readiness.py \
     --manifest "$READINESS_MANIFEST" --reviewed-manifest-sha "$REVIEWED_MANIFEST_SHA" \
     --live-execution "$READINESS_EXECUTION" --controller-index "$CONTROLLER_INDEX"
   ```

   With local copies of the same provider records, use `--job-export`,
   `--execution-export`, and `--stdout-export` in place of `--live-execution`.
3. Before creating credentials or starting the signing clock, run
   `python3 -B containers/mb03-controller/rehearsal_fixture_slot.py ack-drill --attempt "$STORAGE_ID"`
   as the authenticated repository reader, using the exact authorized attempt UUID for `STORAGE_ID`.
   Use `full` for the full rehearsal. The signed publication destination is
   `pbos/rehearsal/<attempt>/<mode>` on the pinned `rehearsal/v2` base.
   The check inspects the pinned base, input document, checkout workflow,
   conflicting branch names and all-state PR history. The controller checks
   publication readiness again with its own scoped grant during execution. Review the one-shot execution configuration and planned credential
   references before custody issues short-lived test credentials and signs the
   package. Match the actual numbered references to the approved configuration
   before submission. Use one task, parallelism one, and zero retries. The
   separately approved live configuration uses `--disposable-rehearsal` on the dedicated
   staging job with `PBOS_REHEARSAL_EXECUTION_APPROVED=true` and
   `PBOS_MISSION_EXECUTION_APPROVED=false`. Keep separate approvals for the drill
   and final rehearsal. The approval preview starts the 15-minute signature
   window, so create it when the run is ready for custody.

Prepare the executable Job for review from the matching readiness render and
signed controller export. Use the verified fixture bot user ID `365019426` for
both `writerBotId` and `WRITER_BOT_ID` in the commands below. The App ID and
installation ID identify different records. [Fixture writer setup](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7426735129)

Set `REVIEWED_SIGNED_CONFIG_SHA` to `.verification.signedConfigSha256` from the
saved, independently reviewed `READINESS_RENDER_OUTPUT`. The bindings-only
execution receipt identifies that same render by `manifestSha256`. The
configuration digest pins the signed workload and effective secret aliases.
The rollout comparison excludes the provider's client-name and client-version
annotations. If a fresh signed-job export differs from the reviewed
configuration, reconcile it before issuing credentials or signing.

Set `writerSecret` and `vercelSecret` to objects with `name` and numbered
`version` strings for their dedicated rehearsal credentials. The broker's admin
and upstream keys and Mission 001's writer and recovery approval are reserved
for their respective workloads. The renderer takes only references and emits a
manifest digest for review. It preserves the existing read-only mounts, fixture UUID,
controller identity, and task policy, and fills in the execution-only bindings.

```sh
python3 -B containers/mb03-controller/rehearsal_execution_manifest.py \
  --readiness-job "$READINESS_MANIFEST" --reviewed-readiness-sha "$REVIEWED_MANIFEST_SHA" \
  --reviewed-signed-config-sha "$REVIEWED_SIGNED_CONFIG_SHA" \
  --signed-job "$SIGNED_JOB_EXPORT" --inputs "$REHEARSAL_EXECUTION_INPUTS" --ack-drill
```

Run the same command with the final rehearsal's own readiness manifest and
credential references, omitting `--ack-drill`. Review the complete output and
record its `.verification.manifestSha256` as `REVIEWED_EXECUTION_MANIFEST_SHA`.

Prepare the exact replacement from local provider exports and the independently
accepted bindings run. Use a fresh Cloud Run v1 export of the dedicated job
following that execution. Set `REVIEWED_BINDINGS` to a JSON object with
`jobUid`, `jobGeneration`, `executionCount`, the full `execution` resource,
`executionUid`, and `receiptSha256` from the independently reviewed record.
Use integers for the generation and count. Keep the bindings manifest,
execution and original stdout exports together.

```sh
python3 -B containers/mb03-controller/rehearsal_execution_manifest.py \
  --readiness-job "$READINESS_MANIFEST" --reviewed-readiness-sha "$REVIEWED_MANIFEST_SHA" \
  --reviewed-signed-config-sha "$REVIEWED_SIGNED_CONFIG_SHA" \
  --signed-job "$SIGNED_JOB_EXPORT" --inputs "$REHEARSAL_EXECUTION_INPUTS" --ack-drill \
  --reviewed-execution-manifest-sha "$REVIEWED_EXECUTION_MANIFEST_SHA" \
  --before-job-export "$BEFORE_REHEARSAL_JOB" --bindings-execution-export "$BINDINGS_EXECUTION_EXPORT" \
  --bindings-stdout-export "$BINDINGS_STDOUT_EXPORT" --reviewed-bindings "$REVIEWED_BINDINGS" \
  --controller-index "$CONTROLLER_INDEX" > "$EXECUTION_REPLACEMENT_REVIEW"
```

The planner reproduces the executable manifest, verifies the accepted bindings
receipt against the current job, and adds that job's `resourceVersion` to the
replacement. Review the full result and the replacement digest before approving
the exact regional v1 `replaceJob` request. Read back the same job UID, one Ready
generation advance, and the same execution count, latest execution and summary.
A changed baseline needs a fresh review. [Cloud Run v1 replaceJob](https://docs.cloud.google.com/run/docs/reference/rest/v1/namespaces.jobs/replaceJob)

After the approved executable configuration and numbered credentials are in
place, verify them from the authenticated staging session before starting the
signing window. Set `EXECUTION_RENDER_OUTPUT` to the saved execution render
and `REVIEWED_EXECUTION_MANIFEST_SHA` to its independently reviewed
`.verification.manifestSha256`.

```sh
python3 -B containers/mb03-controller/rehearsal_execution_preflight.py \
  --manifest "$EXECUTION_RENDER_OUTPUT" --reviewed-manifest-sha "$REVIEWED_EXECUTION_MANIFEST_SHA" --live
```

The preflight checks the Ready job against the reviewed configuration, checks
the isolated rehearsal bindings and provider signing mount, and reads the exact
writer and Vercel versions' names and states. Both versions must be `ENABLED`.
To review provider exports locally, replace `--live` with
`--job-export "$EXECUTION_JOB_EXPORT" --secret-version-exports "$EXECUTION_SECRET_VERSION_METADATA"`.
The latter input is a JSON array with a `name` and `state` for each version.
Keep the check close to signing and submission. Credential authentication and
the approved execution have their own evidence. [Cloud Run secret checks](https://docs.cloud.google.com/run/docs/configuring/jobs/secrets#how-secrets-are-checked-at-deployment-and-runtime)

Once the drill is ready for your signature, work in the custodian's interactive
terminal on the Mac. Use canonical paths for the dedicated rehearsal key files
and local approval files. Keep the preview and key files owned by the custodian
with no group or other access. Set `REHEARSAL_APPROVAL_PREVIEW` and
`SIGNED_DRILL_APPROVAL` to fresh paths and set `REHEARSAL_PRIVATE_PEM` to the
private PEM on the unlocked encrypted custody volume.

```sh
umask 077
./node_modules/.bin/tsx pbos/tools/mb03-mission-package.ts \
  --preview-disposable-rehearsal "$REHEARSAL_PUBLIC_PEM" "$DRILL_UUID" \
  "$WRITER_BOT_ID" "$TEST_OPERATOR_ID" --ack-drill > "$REHEARSAL_APPROVAL_PREVIEW"

./node_modules/.bin/tsx pbos/tools/mb03-sign-rehearsal.ts \
  "$REHEARSAL_APPROVAL_PREVIEW" "$REHEARSAL_PUBLIC_PEM" "$REHEARSAL_PRIVATE_PEM" \
  "$SIGNED_DRILL_APPROVAL" --ack-drill
```

The signer displays the reviewed scope and fingerprint. Compare the fingerprint
with the staged rehearsal public key review, check the mode and UUID, then enter
the displayed phrase. At the hidden prompt, enter the PEM's passphrase if the
PEM is encrypted, or press Return if the custody volume protects the PEM.
The signer verifies the envelope and creates the new approval file with mode `0600`.
Use that file and the checked-in reviewed preimage to build the package within
the same approval window. The packager checks the preimage against its pinned
SHA-256.

```sh
./node_modules/.bin/tsx pbos/tools/mb03-mission-package.ts \
  --disposable-rehearsal "$SIGNED_DRILL_APPROVAL" \
  pbos/production-runtime/tests/fixtures/mission-001-reviewed-input.md \
  "$DRILL_PACKAGE" "$REHEARSAL_PUBLIC_PEM" "$DRILL_UUID" "$WRITER_BOT_ID" --ack-drill
```

Set `PBOS_REHEARSAL_DRAFT_ACK_DRILL=withhold-one-create-response` only in that
drill's approved live configuration. For the final rehearsal, use its own UUID,
preview, signed approval, and package. Omit `--ack-drill` from all three commands
and leave the drill environment field unset.

### Review access to the drill's storage

The bindings-only run verified the mounts, seed, and journal protection. The
Mac handoff still needs object-level write evidence for the drill. Review the
proposed project roles and bucket conditions offline with the two recorded
attempt UUIDs. The output is an IAM plan for review. [Mac checkpoint](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7426825158)

```sh
python3 -B containers/mb03-controller/rehearsal_storage_access.py \
  --attempt-nonce d9ca1596-d6ec-4c70-b1be-de6f0861bdd6 \
  --neighbor-attempt-nonce fe459ed7-a16f-408f-b870-64db012dd8f0
```

The runtime replaces `state/genesis-state.json` with a generation precondition
and creates and removes `state/genesis-state.json.lock`. GCS requires both
create and delete permission to replace the existing state object. The state
writer role covers only those two names. The create-only role covers the
drill's `evidence/` prefix and its exact journal reservation. The custodian
supplies `state/mission.json` separately. The runtime retains read access to
the fixture mounts and metadata access to the journal bucket. [GCS overwrite permissions](https://docs.cloud.google.com/storage/docs/json_api/v1/objects/insert) · [Bucket IAM conditions](https://docs.cloud.google.com/storage/docs/access-control/iam#conditions)

From the authenticated staging session, save the raw JSON API
`buckets.getIamPolicy` response for each bucket named in `proposedBucketBindings`.
Request `optionsRequestedPolicyVersion=3` so existing conditions are included.
Set `REHEARSAL_DATA_POLICY` and `REHEARSAL_JOURNAL_POLICY` to those two local
files. [Cloud Storage IAM policy API](https://docs.cloud.google.com/storage/docs/json_api/v1/buckets/getIamPolicy)

```sh
python3 -B containers/mb03-controller/rehearsal_storage_access.py \
  --attempt-nonce d9ca1596-d6ec-4c70-b1be-de6f0861bdd6 \
  --neighbor-attempt-nonce fe459ed7-a16f-408f-b870-64db012dd8f0 \
  --data-policy "$REHEARSAL_DATA_POLICY" --journal-policy "$REHEARSAL_JOURNAL_POLICY"
```

Each report entry under `proposedPolicies` preserves the bucket's existing
bindings and etag in `policy`. Match the proposed role permissions to the
staging custom roles, and skip entries with an empty `addedBindings`. If an
etag changes, get fresh snapshots and review the new proposals. [Cloud Storage policy update API](https://docs.cloud.google.com/storage/docs/json_api/v1/buckets/setIamPolicy)

For read-back from an authenticated staging session, run the plan command
with `--inspect` in place of the policy files. This reports Policy Troubleshooter decisions for
the runtime identity against both buckets. A modeled decision does not exercise
a Cloud Storage write. Keep any mismatch open until its cause is reconciled. Each object check supplies its name and type as condition context.
A bucket-level create denial alone cannot answer an object-name condition.
The report includes expected allows and denials for the two attempts, including
denials for creating and deleting the neighboring attempt's lock. The command
exits nonzero for mismatches or inconclusive evidence.
[Policy Troubleshooter](https://docs.cloud.google.com/policy-intelligence/docs/troubleshoot-access)

Also inspect the live seed generation, state lock, journal reservation, and package destination
from the custodian's authenticated staging session before issuing credentials
or signing. Supply the exact generation from the reviewed seed record. For
the lost-acknowledgment drill, use this command.

```sh
python3 -B containers/mb03-controller/rehearsal_storage_access.py \
  --attempt-nonce d9ca1596-d6ec-4c70-b1be-de6f0861bdd6 \
  --inspect-before-signing 1796413006994507
```

Before signing, the inspector also verifies public access prevention on both buckets,
locked retention of at least 365 days on the journal, and an empty journal lifecycle
rule list. The runtime rechecks journal protection with its own identity at reservation.

The command reads metadata for those four exact objects. If a package already exists,
record its generation and reconcile custody before signing. A passing check is a
point-in-time observation. Any separately authorized upload must use a create-only
precondition (`ifGenerationMatch=0`). After packaging, `--inspect-objects` remains
available for checking the seed, lock, and reservation. Both checks report a present
lock or reservation, a missing or changed seed generation, and retention or
holds that could stop replacement or lock removal. A denial or ambiguous
response leaves absence unverified. Use the final rehearsal's own UUID and
reviewed generation for its check. Keep this report with the separate runtime
IAM check and journal protection evidence. Save the actual write for the
separately approved rehearsal. [Cloud Storage retention](https://docs.cloud.google.com/storage/docs/bucket-lock) · [Object holds](https://docs.cloud.google.com/storage/docs/object-holds)

## Independent rehearsal draft acknowledgment evidence

The drill lets one draft create reach GitHub, records the request ID and draft
identity from its HTTP 201, and withholds that reply from the publisher. PBOS
must find the exact draft by reading GitHub. A second create attempt
invalidates the drill before it reaches GitHub.

After the approved drill completes, collect evidence from staging stdout and
GitHub while the drill draft is open. Use its full Cloud Run execution resource.

```sh
python3 -B containers/mb03-controller/rehearsal_gate.py inspect-draft-ack \
  --execution "$DRILL_EXECUTION"
```

The command checks the private repository, all-state PR inventory, writer,
base, head and exact one-file tree. Preserve both returned evidence fields for
independent review and retire the drill's temporary credentials under custody.
Reconcile the existing execution and its evidence if submission or cleanup is
uncertain.

## Independent full-chain rehearsal evidence

After the separately approved final rehearsal completes, verify the broker
stream with `verify-broker-stream`, check worker shutdown as shown below, and
use `inspect-ci --attempt "$STORAGE_ID"` for the final execution, worker archive digest, and writer bot
ID. Omit the attempt only when inspecting the historical fixed-branch draft. Record a successful run of the pinned workflow at the final draft's
exact head. Retire the final rehearsal's temporary credentials and check the exact
numbered Secret Manager versions with `verify-secret-version-retirement`.

Assemble the final receipt from that execution's broker, worker, draft,
exact-head CI, and retirement evidence. Include the two drill fields from the
separate execution and draft. Obtain independent review of the complete receipt.
Before signing, the gate re-reads the executed configuration and original drill
stdout. It checks the drill's controller image, identity, command, and exact
runtime policy against the reviewed staging pins and verifies its UUID-specific
state and evidence mounts and rehearsal journal routing. The gate reads the
exact numbered versions of both attempts' temporary credentials in Secret
Manager and requires them to be disabled or destroyed. The reader needs
access to the disposable job, its stdout, the disposable repository, and
secret-version metadata.

### Independent rehearsal shutdown evidence

From the reviewed Core checkout with its locked dependencies installed, use the
existing execution export, controller result, exact retained archive and the
provider's **public** PEM. Run this before posting the independent receipt review.

```sh
python3 -B containers/mb03-controller/rehearsal_gate.py verify-worker-shutdown \
  --controller-result "$CONTROLLER_RESULT" --execution-export "$EXECUTION_EXPORT" \
  --worker-archive "$WORKER_ARCHIVE" --provider-public-pem "$PROVIDER_PUBLIC_PEM"
```

On success, copy the returned `workerShutdownProof` and `checks.workerShutdown`
into the receipt for that execution. Keep the other checks in the receipt.
The gate rechecks the signatures for provisioning, the returned edit and
shutdown against the provider identity and public-key fingerprint on the signed
controller and the executed rehearsal. The archive digest must match the worker
edit check, and all three records must describe one Sandbox within the execution
window. Independent review of the complete receipt and credential retirement
are still required.

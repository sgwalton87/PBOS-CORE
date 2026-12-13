# MB-03 forward continuation: completion sequence

This runbook separates source validation from independent acceptance and live execution. A passing test suite does not create a mission approval, a reservation, a deployment or a certification receipt. The protected forward entry requires a separately reviewed deployment, a signed decision, an owner-confirmed nonce and matching live observations. Deploying the source alone grants no execution authority.

## 1. Validate the implemented source

From the repository root:

```bash
git switch mb03/forward-continuity
git pull --ff-only origin mb03/forward-continuity
if [ ! -f scripts/verify-mb03-forward.sh ]; then
  git restore --source=HEAD --worktree --ignore-skip-worktree-bits -- scripts/verify-mb03-forward.sh
fi
npm run verify:mb03:forward
gh pr checks 317 --repo sgwalton87/PBOS-CORE
```

The restore step repairs a missing script from the exact checked-out commit, including when a sparse checkout omitted it. It leaves a present script untouched. The script is tracked as an ordinary file and runs through Bash, so it does not require an executable permission change. If Git reports that the path does not exist in `HEAD`, stop and confirm the checkout and pulled branch instead of recreating the script by hand.

The local command runs TypeScript checking, all forward tests, historical admission and composition regressions, signer and mission-package tests, protected-controller tests, and the Python controller suite. It ends with `FORWARD_SOURCE_CHECKS_PASSED` only if every check succeeds. It performs no authenticated cloud operation. If dependencies are absent, run `npm ci --ignore-scripts` first. CI uses Node 22. Python 3 and Ruby are also required; the existing controller tests use Ruby to parse deployment manifests. The command checks these prerequisites and detects omitted tracked forward/Python tests before starting verification.

The exact-PR-head controller CI job runs this same `npm run verify:mb03:forward` command, followed by the additional PostgreSQL, custody, provider and storage checks. A missing script or a broken package entry therefore fails CI directly. Skipped deployment or mission jobs are not execution evidence.

## 2. Verify implementation gates 1.06–1.12

These are the operator's implementation gates. Keep the 1.01–1.05 decision, contract, integrity, cryptography and authorization checkpoint intact. Record a green implementation result only against the tested commit and its actual CI evidence. The current commit and CI results are recorded in [PR #317](https://github.com/sgwalton87/PBOS-CORE/pull/317); this table defines the pass conditions instead of assuming the status of a later checkout.

| Gate | Implementation and validation mapping | Pass condition |
| --- | --- | --- |
| **1.06 Authenticated rehearsal evidence** | Mandatory external decision and observed parity; authenticated independent review; source-derived publication/CI policy; signed scope-specific isolation. Covered by `test_forward*.py` and `mission-forward-host-observation.test.ts`. | Valid evidence passes; altered reviews, source, parity, time bounds and image mappings fail. |
| **1.07 Protected admission integration** | Protected controller calls the authenticated observer and coordinator while preserving the execution guard. Covered by forward admission, authenticated-decision, authorization, protected-controller, container staging and composition regressions. | The shared decision contract is enforced and the authorization stop runs before secret staging or external access. |
| **1.08 Reservation journal integration** | Allowlisted authenticated generation reads, retention checks and one create-only claim. Covered by `mission-forward-journal-read.test.ts`, claim and admission tests, including denials and lost responses. | Exact immutable generations pass; drift, denied access and ambiguous responses block without retry. |
| **1.09 Hosted coordinator integration** | Fresh authority checks, durable fencing, one consumed worker permit under concurrency, and prevention of duplicate submission after uncertain acknowledgment. Covered by composition, admission and isolated PostgreSQL tests. | One admitted worker and proposal at most, with valid authority and fence at every required boundary. |
| **1.10 Worker and checkpoint propagation** | Signed worker lifecycle and exact output propagate into the encrypted checkpoint and receipt-bound version/fence. Covered by composition, hosted worker and checkpoint verifier regressions. | Decision, nonce, output, worker evidence and durable checkpoint agree; failed disposal or persistence prevents success. |
| **1.11 Independent delivery verification** | Independent checkpoint read/decryption and cross-binding, signed evidence, authenticated receipt/parity acceptance, exact draft bytes/tree, and required CI on the draft head. Covered by forward independent-delivery/checkpoint and historical delivery regressions. | Read-only verification rejects changed or missing evidence, unsafe database privileges and altered checkpoint contents. |
| **1.12 Full regression and security testing** | Exact-head operator verification command, full TypeScript/Python suites, typecheck/build, isolated PostgreSQL tests, protected image smoke checks and negative authorization/tampering cases. | All applicable checks pass on the stated commit; skipped live jobs are reported separately. |

Green implementation gates record working code and regression evidence. Live rehearsal acceptance, credential custody, deployment, mission dispatch and certification still require their own artifacts and approvals. The readback commands below validate those artifacts when they exist; source validation does not issue them.

The repository does not contain a fabricated forward rehearsal receipt. The existing gate requires the genuine reviewed packet at `infra/mb03/mission-001-rehearsal-receipt.json`, committed as evidence. Old rehearsal acceptance cannot automatically cover a changed controller image or changed policy bytes.

Before any live attempt, the separately authorized rollout must supply an immutable controller image and its verified source commit, a final external decision, a current forward rehearsal receipt and parity review, and the existing signed authorization/custody inputs. The image checks the exact command, task identity, signed decision and receipt before copying any private credential. The controller repeats the check, authenticates the provider observations and both independent reviews, and scopes authorization to the current execution, nonce and decision digest. The scope closes on return, failure or signature expiry. A repeat still encounters the create-only journal. The A1 disposable rehearsal uses its own entrypoint and cannot issue this authorization.

## 2a. Generation 50 controller refresh with execution disabled

Skip this generation-specific procedure once the job has advanced. Never reset a job or its execution history to satisfy the old baseline.

The existing protected rollout workflow has a `forward-disabled-publication` image-source option. This is an interim deployment preparation for operator gates 2.03–2.06. It is not the final rehearsal configuration or mission authorization. The historical image-only choices for generations 41–48 retain their existing contracts.

The generation 49 transition has already completed. The protected planner now checks the generation 50 job identity, exact spec, [deployed image](https://github.com/sgwalton87/PBOS-CORE/actions/runs/48105892098), worker pin, count 34 and historical `gj87g` export. It permits only an image change. The unique literal `PBOS_MISSION_EXECUTION_APPROVED=false` must remain in place. Stop on drift or an uncertain replacement and reconcile the provider state before any further action.

A successful push build such as [49070044192](https://github.com/sgwalton87/PBOS-CORE/actions/runs/49070044192) cannot supply the owner-dispatched publication receipt. Reuse an eligible run for the intended source if available. Otherwise dispatch `mb03-playbook-controller-image.yml` on reviewed main with only `publish_image_source_sha` set to that exact commit and obtain the independent staging environment review.

Select the publication by its real successful owner-dispatched image workflow run and source SHA. The existing authenticated artifact reader verifies the run, source, publication job, required steps, artifact digest and raw OCI manifest; it does not infer source provenance from a mutable registry tag. The plan separately binds the rollout workflow commit, image source commit, publication run, artifact and Linux/AMD64 image. It requires the retained manifest, so an older artifact without it cannot enter this path.

After the implementation is reviewed and merged, and a new protected image publication from the intended source succeeds, a separately approved plan can be requested through the existing workflow:

```bash
gh workflow run mb03-rollout-rehearsal-controller.yml \
  --repo sgwalton87/PBOS-CORE --ref main \
  -f mode=plan \
  -f reviewed_core="${REVIEWED_ROLLOUT_CORE:?Exact current main commit required}" \
  -f image_source=forward-disabled-publication \
  -f published_core="${REVIEWED_IMAGE_CORE:?Exact published image source required}" \
  -f image_publication_run_id="${IMAGE_PUBLICATION_RUN_ID:?Successful manual image publication run required}"
```

Plan mode makes authenticated reads and returns a proposal with `missionExecutionDisabled: true`; that field describes the proposed configuration, not an observed deployment. Review its exact SHA-256 and the generated approval sentence. Apply mode must use the same source/publication bindings and the reviewed plan digest, with the protected environment approval explicitly stating that live execution is disabled. The workflow rechecks publication evidence and then current main, owner/run identity and approval immediately before its one compare-and-swap replacement. An uncertain response is reconciled with GETs only. Verified deployment requires generation 50, the same job UID, unchanged execution history, and the exact proposed effective spec with the literal mission flag still false.

No command in this section starts a Cloud Run execution. Do not use the older signed-controller deployment workflow for this interim disabled configuration. A changed source/image invalidates any assumption that prior rehearsal acceptance covers it; final rehearsal, signature, nonce, reservation and execution remain separate steps.

## 3. Verify the final rehearsal and parity readbacks

Once the real receipt is available and the variables point to the actual externally reviewed decision and independently reconstructed parity files:

```bash
python3 -B containers/mb03-controller/rehearsal_gate.py \
  verify-forward-rehearsal \
  --decision "${FORWARD_DECISION_FILE:?Set the real decision file path}" \
  --observed-parity "${FORWARD_OBSERVED_PARITY_FILE:?Set the independent parity file path}"
```

The decision file is the complete constructor wrapper: `decision`, `decisionSha256` and `status`. The parity file is the independently reconstructed record, not a copy made solely to match the reviewed receipt. This command reads provider and GitHub evidence through the existing `gcloud` and `gh` sessions. Success is `FORWARD_REHEARSAL_READBACK_VERIFIED`, with execution authority and certification both false.

## 4. Protected-controller inputs for a separately authorized rollout

Alongside the existing mission, custody and scoped Platform writer configuration, forward mode consumes:

| Binding | Purpose |
| --- | --- |
| `PBOS_FORWARD_DECISION_FILE` | Private mounted file containing the exact signed decision wrapper |
| `PBOS_FORWARD_REHEARSAL_FILE` | Private mounted file containing the independently accepted rehearsal packet |
| `PBOS_FORWARD_IMAGE_BUILD_RUN_ID` | Successful protected image-publication workflow run that binds the source commit to the image digest |
| `PBOS_FORWARD_GITHUB_READ_TOKEN` | Separate approved read credential for Core, the rehearsal fixture and Platform; never the scoped Platform write grant |
| `PBOS_RECOVERY_APPROVAL_JSON` | Existing custody channel carrying the forward-schema signature |
| `PBOS_SUCCESSOR_OWNER_NONCE` | Owner-confirmed nonce matching that signature and decision |

The observer uses authenticated GETs and verifies the build artifact's SHA-256 before reading its pinned image. The artifact must still be available. New publications preserve the raw registry manifest in the existing readiness artifact. Its bytes must hash to the approved root image digest; an OCI index must name exactly one Linux/AMD64 child to establish the executed child image. Older artifacts without this proof can establish only the identical root image. The active task's effective configuration must match the approved job, including the existing forward argument override; only the signed approval, owner nonce and scoped writer grant are treated as per-execution inputs. Current execution history must prove exactly one new execution after the reviewed baseline.

These names describe a future reviewed deployment contract. This runbook does not create credentials, widen grants, deploy, sign or dispatch.

## 5. Verify a completed, separately authorized forward delivery

The independent verifier additionally requires:

- `PBOS_FORWARD_REHEARSAL_FILE`: the exact accepted packet supplied to the protected controller. If omitted, the historical tracked receipt path is used. The verifier checks both independent review records and the receipt's validity at execution time.
- `PBOS_FORWARD_IMAGE_MANIFEST_FILE` (when needed): the raw `mb03-controller-manifest.json` from the existing image-publication artifact. It is required when Cloud Run reports a child image digest of the approved OCI index. The verifier authenticates the exact bytes against the reviewed root digest and accepts only its unique Linux/AMD64 child. If supplied, invalid bytes block verification even when the execution reports the root image.
- `PBOS_FORWARD_VERIFIER_DATABASE_URL`: the existing pinned mission database through a separate read-only verifier role.
- `PBOS_FORWARD_VERIFIER_NEON_ROLE`: that role's name. The verifier checks server-side identity and effective checkpoint privileges.
- `PBOS_FORWARD_CHECKPOINT_KEY_FILE`: an absolute, canonical path to the existing base64 checkpoint key, held locally by its custodian with owner-only permissions. Do not put the key in chat, command arguments or the repository.

Once those bindings and the actual completed execution values exist:

```bash
node --import tsx pbos/tools/mb03-verify-terminal-delivery.ts \
  --forward-continuation \
  "${FORWARD_DECISION_FILE:?Set the real decision file path}" \
  "${FORWARD_EXECUTION:?Set the completed execution name}" \
  "${FORWARD_RESULT_SHA256:?Set the archived result digest}" \
  "${FORWARD_CONTROLLER_IMAGE_DIGEST:?Set sha256: plus the image digest}" \
  "${PLATFORM_CI_RUN_ID:?Set the CI run on the exact draft head}"
```

`FORWARD_CONTROLLER_IMAGE_DIGEST` is `sha256:` followed by 64 lowercase hexadecimal characters, not a full registry URL. Success is `FORWARD_DELIVERY_READBACK_VERIFIED`. The result includes the verified checkpoint digest, ciphertext digest, fence owner, token and version. Missing checkpoint access, modified encrypted bytes, changed output/nonce/decision, missing CI or a changed database row blocks success. Certification remains subject to independent acceptance of that complete result.

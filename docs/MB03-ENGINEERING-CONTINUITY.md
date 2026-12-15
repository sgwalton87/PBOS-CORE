# MB-03 engineering continuity · 2026-12-06 Pacific

## Current checkpoint · generation 23 at count 20

The [lost-ack drill was independently accepted](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7456024084). The [full rehearsal bindings receipt was independently accepted](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7456091045). Preserve both results. On version-13 credential setup, the Mac ran out of writable storage. The setup stopped before the job replacement. The full worker rehearsal and both missions remain pending. [Version-13 reconciliation](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7456185343)

For a future separately approved setup, stage the reviewed `containers/mb03-controller/rehearsal_local_handoff.py` as `handoff.py` in the new private helper directory alongside its attempt-specific custody, setup admission, configuration and private dialog adapters. Keep `rehearsal_receipt_storage.py` importable from the same reviewed source. Run the normal `start_setup.py` entry point only after confirming the new approved packet and empty version slots. The repaired helper allocates and syncs cleanup space before presenting the token prompt, atomically publishes the time window before storing either secret, and releases its reserve before cleanup. A zero-byte file cannot serve as an expiry receipt. A new executable manifest must reflect the next unused secret versions; confirm its digest and independent review before changing anything live.

## Earlier phone checkpoint · signed generation 49

Signed staging reached generation 49 at count 34. The disposable job reached generation 21 Ready at count 17, then completed one bindings-only check at count 18. Broker revision `pbos-mb03-model-broker-00006-jp7` served the reviewed configuration. PlaybookNoReply accepted the bindings receipt. The next step is to render the lost-acknowledgment drill against generation 21 at count 18 and compare it to the accepted receipt. Missions delivered: 0/2. The older publication and rollout commands below are historical. Begin by reading subsequent issue comments for intervening actions.

1. Open the [receipt in issue #95](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7455767362) and [Cloud Run execution](https://console.cloud.google.com/run/jobs/executions/details/us-west1/pbos-mb03-playbook-rehearsal-2wmsn?project=pbos-genesis-staging) using your existing signed-in accounts. The [independent acceptance](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7455787041) records the matching UID and hash. Expected execution UID `55178a9c-521c-4401-b18a-d42c610712d3`, receipt SHA-256 `281bc114fc954a9c8e7602f63d65407eb0af622a51fd748ec8aa2cab95607a7d`.
2. For read-only Terminal checks from a phone, open [Google Cloud Shell](https://shell.cloud.google.com/?project=pbos-genesis-staging) with an already authorized identity and run the block below. Compare both job rows with this checkpoint. If the counts moved, reconcile the newer execution and its evidence first.
3. Open [the reviewed setup packet](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7455653115). Both seeds, both namespace rows and three IAM transfers are complete. The drill seed generation is `1796552103980819`; the full seed generation is `1796552116505005`. Drill UUID `a5e0658c-d0ab-4689-b93c-84f31983fbbd`; full rehearsal UUID `866885ed-4049-4c22-8f09-a1301688bfce`. The bindings check did not exercise the worker, broker inference or publisher.
4. After receipt review, prepare the exact drill execution configuration against the current live job, obtain its scoped approval, and run the disposable lost-ack drill once. Verify recovery of exactly one draft on the same head. Repeat the full-chain rehearsal on the final configuration, verify exact-head CI, Sandbox shutdown and credential retirement, and have its receipt independently accepted. The signing helper runs on Viveca’s authenticated Mac with her encrypted volume. A phone can review and approve through GitHub; keep private keys on that Mac. Record new run-specific commands on #95 before starting a timed handoff.
5. Gate 20 closes only on final configuration parity and independent acceptance. Then use the reservation disposition, fresh preflight, reviewer approval, custodian signature and exact owner nonce for Mission 001. Verify the real draft, exact-head CI, shutdown and independent execution receipt. Mission 002 requires its own package and approvals. Certify MB03 after both sets of mission evidence pass the acceptance ledger below.

```sh
for job in pbos-mb03-playbook-codex pbos-mb03-playbook-rehearsal; do
  gcloud run jobs describe "$job" --project=pbos-genesis-staging --region=us-west1 --format='value(metadata.generation,status.executionCount,status.latestCreatedExecution.name)'
done
gcloud run jobs executions describe pbos-mb03-playbook-rehearsal-2wmsn --project=pbos-genesis-staging --region=us-west1 --format='yaml(metadata.uid,status.conditions,status.completionTime)'
```

Operator checkout `/Users/bulletproof/PBOSv2/mb03-closing-controller-plan` at `ca17250`; repository integration checkpoint `48a48bda0ff4e245e7238df75127daf613a8d02b`. Evidence directory `/Users/bulletproof/PBOSv2/audit-evidence/mb03-certification-gate/2026-12-06-generation49-setup`. The [checkpoint](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7455734847) and subsequent receipt preserve the partial setup and its successful continuation. If ChatGPT loses context, give it the receipt link and this document and ask it to reconcile later comments before any write. Personal Codex allowance is separate from hosted worker API billing; current personal quota has not been verified.

## Historical checkpoint and operating procedures

**Resume at image publication for the bounded closing-turn fix. Mission 001 and Mission 002 are on hold.** This is a restart point for an engineer using ChatGPT and Terminal. A new chat does not inherit access to the Mac, cloud, private repos, approvals or the custodian. Preserve the original issue, object generations, branches, locks and execution reservations.

## Checkpoint and evidence

| Target | Identity and status |
|---|---|
| Core | https://github.com/sgwalton87/PBOS-CORE · main at integration checkpoint `5e9f01f0782b4d3644dcf86b7e1d7787d4338441`. [PR 310](https://github.com/sgwalton87/PBOS-CORE/pull/310) head `d99cdf51b5426b5f6b15896ed5d98ba7a69d4105` on `fix/mb03-bounded-closing-turn`, based on `4789897140066bb03acd88c5f6da7f9bd94300f7`. PlaybookNoReply approved that head. Nine CI jobs passed, seven conditional jobs skipped. Local focused tests: 160 TypeScript and 42 Python. No evidence of live acceptance of this fix. |
| Mac | Shared Git checkout root `/Users/bulletproof/PBOSv2/mb03-dispatch-fix`; repair worktree `/Users/bulletproof/PBOSv2/mb03-bounded-closing`; this document’s worktree `/Users/bulletproof/PBOSv2/mb03-engineering-continuity`, branch `docs/mb03-engineering-continuity`. Use a fresh detached worktree for commands below. |
| Evidence | `/Users/bulletproof/PBOSv2/audit-evidence/mb03-certification-gate/2026-12-06-controller-rollout-generation48/{ack-drill,full}`. Local collector scripts depend on attempt-specific inputs and helpers. Treat those directories as historical evidence. Remote record: https://github.com/sgwalton87/PBOS-CORE/issues/95 |
| Signed staging | Project `pbos-genesis-staging`, region `us-west1`, job `pbos-mb03-playbook-codex`, generation 48, execution count 34, latest `pbos-mb03-playbook-codex-gj87g`. Preserve its reservation and prior dispositions. [Signed rollout](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7454176403) · [Reservation decision](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7433474635) |
| Disposable staging | Job `pbos-mb03-playbook-rehearsal`, generation 20, count 17. Broker revision `pbos-mb03-model-broker-00005-22h` previously read back serving 100%, model `gpt-4.1-mini`, upstream secret version 3. Recheck live before planning. |
| Targets | Real proposals: https://github.com/sgwalton87/playbook-platform. Disposable only: https://github.com/sgwalton87/mb03-staging-rehearsal. Vercel worker project `pbos-mb03-canary` under `pbos-genesis`. Disposable Neon compute `ep-crimson-hall-arwa9ba2`, branch `br-blue-thunder-arwow6zx`, DB `mb03_rehearsal_clean`. Match the attempt namespace to the seed and isolated journal. |

**Acceptance ledger: 19 green within their evidence scopes, 1 yellow, 5 red; 0/2 certified missions.** Original item numbers, autonomy-map triggers and historical proofs are in the [25-row ledger](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7447687127). Apply the newer execution below over the ledger’s older count-16 snapshot.

- 🟢 01–14: pinned inputs, isolated worker tests, state and configuration proofs; preserve their original scope. 15: lost-ack attempt `18372308-d27f-49c0-9ac8-f9ab5c7cd520`, execution `hgw8p`, recovered [draft #5](https://github.com/sgwalton87/mb03-staging-rehearsal/pull/5) exactly once, [CI on 889ebfd](https://github.com/sgwalton87/mb03-staging-rehearsal/actions/runs/47629021773/job/146017014829), shutdown and credential retirement verified. [Receipt](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7454557557)
- 🟢 16–19: earlier full rehearsal `rpkwf` demonstrated live broker responses, exact edit, draft, exact-head CI, shutdown and retirement under its then-current configuration. [Receipt](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7453414965) · [Independent acceptance](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7453437781)
- 🟡 20 (A11, E09, E10): final configuration parity and independently accepted full-chain receipt. Latest full attempt `a7ae28ad-2d7f-4541-928a-2da7bb9da5a4`, manifest `785c9e06a671f8c674eb1fab2056c913dd1e57687c8d5747b475f59eb4bb9d0e`, count 16 → 17. Exact edit, two completed commands, worker exit 1, Sandbox disposal verified, zero PRs on its branch, issuer recorded retirement. Broker streams 1 and 2 completed; third request rejected 403 before upstream. Offline replay reproduced it. [Execution](https://console.cloud.google.com/run/jobs/executions/details/us-west1/pbos-mb03-playbook-rehearsal-cdbpb?project=pbos-genesis-staging) · [Diagnosis](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7455071127)
- 🔴 21–25: real Mission 001 admission and delivery evidence remain outstanding. A disposable draft does not count toward the two missions.

**Usage boundary.** Personal Codex chat or review allowance can interrupt the operator session or automated PR reviewer. It is separate from the hosted staging worker’s broker lease, project API key, model availability and API billing. The third request above never reached the upstream API. PR #310 permits a third tool-free closing response only on the full rehearsal lease and denies a fourth. Its two-response drill remains bounded separately. Personal balance, percentage and reset time have not been verified; this handoff is usable immediately.

## Terminal resume · read first

Use zsh on the authenticated Mac, with Git, GitHub CLI, Google Cloud CLI, Python 3, and Node/npm available. Use explicit project and repo selectors. Keep shell tracing off. Running ChatGPT in a different location does not move local evidence.

```sh
set +x
umask 077
R=sgwalton87/PBOS-CORE
P=pbos-genesis-staging
Z=us-west1
FIX=5e9f01f0782b4d3644dcf86b7e1d7787d4338441
ROOT=/Users/bulletproof/PBOSv2/mb03-dispatch-fix
gh pr view 310 -R "$R" --json state,mergeCommit,headRefOid,reviews,url
gh pr checks 310 -R "$R"
git -C "$ROOT" fetch origin main
git -C "$ROOT" merge-base --is-ancestor "$FIX" origin/main
RUNBOOK_DIR=$(mktemp -d)
git -C "$ROOT" worktree add --detach "$RUNBOOK_DIR/core" "$FIX"
cd "$RUNBOOK_DIR/core"
for j in pbos-mb03-playbook-codex pbos-mb03-playbook-rehearsal; do
  gcloud run jobs describe "$j" --project="$P" --region="$Z" --format='value(metadata.generation,status.executionCount,status.latestCreatedExecution.name)'
done
gcloud run services describe pbos-mb03-model-broker --project="$P" --region="$Z" --format='value(status.latestReadyRevisionName,status.traffic)'
gcloud run jobs executions describe pbos-mb03-playbook-rehearsal-cdbpb --project="$P" --region="$Z" --format='yaml(metadata.uid,status.conditions,status.completionTime)'
gh api "repos/$R/issues/comments/7455071127" --jq .body
```

Expect MERGED and the checkpoint above. A changed count, latest execution, traffic split, or main commit requires reading the intervening evidence before selecting the next action. To independently repeat offline tests:

```sh
npm ci --ignore-scripts --no-audit
npm run test:run -- pbos/master-builder/tests/mb03-model-broker-http-stream.test.ts pbos/master-builder/tests/mb032-vercel-canary.test.ts pbos/production-runtime/tests/hosted-playbook-codex-composition.test.ts
python3 -B -m unittest discover -s containers/mb03-controller/tests -p 'test_rehearsal_gate*.py'
```

## Ordered deployment and acceptance

1. **Publish the candidate broker and controller.** First list runs and reuse a successful publication for the exact approved source. The protected workflows require the current main SHA; a documentation merge can advance it. Review intervening changes and obtain the owner’s exact publication scope before dispatch. PlaybookNoReply independently approves the staging environment. Any temporary registry or service-account IAM must have a matching scoped decision, expiry and removal readback. These commands dispatch publications only; run each once if its publication is absent.
```sh
gh run list -R "$R" -w mb03-model-broker-image.yml --limit 15 --json databaseId,headSha,event,status,conclusion,url
gh run list -R "$R" -w mb03-playbook-controller-image.yml --limit 20 --json databaseId,headSha,event,status,conclusion,url
# Set APPROVED_SOURCE to the literal SHA in the new decision. Run in a subshell.
(
  set -eu
  : "${APPROVED_SOURCE:?reviewed publication SHA required}"
  test "$(gh api repos/$R/git/ref/heads/main --jq .object.sha)" = "$APPROVED_SOURCE"
  gh workflow run mb03-model-broker-image.yml -R "$R" --ref main -f reviewed_core="$APPROVED_SOURCE"
)
# Independently confirm the controller publication is absent and authorized.
(
  set -eu
  : "${APPROVED_SOURCE:?reviewed publication SHA required}"
  test "$(gh api repos/$R/git/ref/heads/main --jq .object.sha)" = "$APPROVED_SOURCE"
  gh workflow run mb03-playbook-controller-image.yml -R "$R" --ref main -f publish_image_source_sha="$APPROVED_SOURCE"
)
```
   Record each actual run ID and use `gh run watch "$RUN_ID" -R "$R" --exit-status`. Download the reviewed run’s public manifests to a fresh directory with `gh run download "$RUN_ID" -R "$R" -D "$RUNBOOK_DIR/artifacts/$RUN_ID"`. Verify source, OCI index hash and Linux/amd64 child digest against registry metadata. A green build-only run is insufficient.

2. **Pin and review rollout code.** At the checkpoint the broker rollout still names source `207757efe88520d184166acf065904538969e72e`. Dispatching that workflow as written selects the old image. Inspect the actual pin and rollout guards:
```sh
git show HEAD:.github/workflows/mb03-rollout-staging-broker.yml
git show HEAD:.github/workflows/mb03-rollout-rehearsal-controller.yml
git show HEAD:containers/mb03-controller/rollout_model_broker.py
python3 -B -m unittest discover -s containers/mb03-controller/tests -p 'test_rollout_model_broker.py'
python3 -B -m unittest discover -s containers/mb03-controller/tests -p 'test_rehearsal_controller_rollout.py'
```
   Prepare a reviewed pin update using the actual published manifests, predecessor revision/generation, unchanged settings and expected execution counts. Include signed-controller parity before accepting the final rehearsal. Review the **target job named in the plan**, even when a workflow filename says rehearsal. After this code is integrated, use the input contract at that commit. For the existing workflow interface the protected broker dispatch is `gh workflow run mb03-rollout-staging-broker.yml -R "$R" --ref main -f reviewed_core="$ROLLOUT_SHA"`. Controller preview is `gh workflow run mb03-rollout-rehearsal-controller.yml -R "$R" --ref main -f mode=plan -f reviewed_core="$ROLLOUT_SHA" -f image_source="$REVIEWED_IMAGE_SOURCE"`. Apply only the independently approved exact plan with the same command using `-f mode=apply -f reviewed_plan_sha="$PLAN_SHA256"` in place of `-f mode=plan`. Re-read job generations, execution counts, image digests and broker traffic after each change. Broker first, then the compatible issuer. Retire temporary access even on failure.

3. **Prepare one fresh isolated attempt.** Bind a unique UUID, branch, immutable seed generation, Neon namespace, worker command and identity, GCS grants, empty journal/package slots and fresh disposable credentials to the reviewed manifest. Confirm which historical proofs the deployed pre-sign gate can reuse; if it requires a matching lost-ack image, run a new separately authorized drill on a fresh slot. Never reuse draft #5 as proof against a different image. Compare worker arguments, identity, isolation, broker route and tool selection, publisher, exact checkout, receipt verifier and deployment pins against the real mission. Explicitly evaluate #310’s last-turn tool restriction against ordinary mission policy. A behavior-changing difference keeps gate 20 yellow until exercised or resolved.

   The Mac's historical `full/collector` and [setup packet](https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7454899165) show the prior implementation. They contain spent bindings. Prepare a new reviewed packet before issuing credentials. Capture the new run-specific commands and absolute paths in issue #95. No valid next UUID, generation, secret versions, signature, plan hash or mission nonce is available from the spent packet. Inspect available interfaces with:
```sh
python3 -B containers/mb03-controller/rehearsal_execution_manifest.py --help
python3 -B containers/mb03-controller/rehearsal_execution_preflight.py --help
python3 -B containers/mb03-controller/rehearsal_gate.py inspect-storage --job pbos-mb03-playbook-rehearsal
python3 -B containers/mb03-controller/rehearsal_gate.py inspect-broker-credentials --controller-mode terminal-successor
```

4. **Sign and submit once, only inside that packet.** Owner authorizes precise UUID, manifest, generation, baseline count, fresh versions, one lease with up to **three** responses for full rehearsal, one draft, one verifier and zero retries. PlaybookNoReply independently reviews the configuration. Custodian stages only the approved disposable GitHub installation grant and one-hour canary-scoped Vercel credential after preflight. Keep the retirement helper open. Compute the earliest cutoff across signature, grant expiries and handoff deadline; the last packet required more than 600 seconds remaining. Use the new packet’s actual cutoff. Stop before signing when insufficient. Viveca uses the local rehearsal key in encrypted custody and checks the displayed scope. The repository signer interface for a full rehearsal is:
```sh
./node_modules/.bin/tsx pbos/tools/mb03-sign-rehearsal.ts "${REVIEWED_PREVIEW:?}" "${LOCAL_PUBLIC_PEM:?}" "${LOCAL_PRIVATE_PEM:?}" "${NEW_SIGNED_OUTPUT:?}"
```
   Use that command only if the packet calls the signer separately. If the new reviewed handoff wraps signing, run only its single handoff command. Enter the displayed phrase and hidden passphrase locally. The package must be created only if absent and read back before one submission. Never run a raw job-execute command as a substitute. On success, failure, timeout or uncertainty, retire both grants, disable the exact secret versions, verify GitHub rejection, Vercel inventory absence and Secret Manager DISABLED. Check metadata with `gcloud secrets versions describe "$VERSION" --secret="$SECRET_NAME" --project="$P" --format='value(state)'` for each approved ephemeral secret. Keep signed packages, private keys, tokens, credential payloads and passphrases out of chat, git and issue comments.

5. **Collect and independently verify the same execution.** Use the new packet's controller result, immutable execution export, worker archive, provider public key, broker logs, retirement metadata and GitHub checkout evidence. Preserve originals before interpreting them. The following local verification commands require those paths from that attempt:
```sh
GATE=containers/mb03-controller/rehearsal_gate.py
python3 -B "$GATE" verify-broker-stream --controller-result "$RESULT" --execution-export "$EXEC_EXPORT" --worker-archive "$ARCHIVE" --broker-logs "$BROKER_LOGS" --broker-revision "$REVISION"
python3 -B "$GATE" verify-worker-shutdown --controller-result "$RESULT" --execution-export "$EXEC_EXPORT" --worker-archive "$ARCHIVE" --provider-public-pem "$PROVIDER_PUB"
python3 -B "$GATE" inspect-ci --execution "$EXECUTION" --attempt "$ATTEMPT" --worker-sha256 "$WORKER_SHA256" --writer-bot-id "$WRITER_BOT_ID"
python3 -B "$GATE" verify-secret-version-retirement --execution "$EXECUTION" --attempt-nonce "$ATTEMPT" --execution-export "$EXEC_EXPORT" --secret-version-exports "$VERSION_EXPORTS"
gh pr list -R sgwalton87/mb03-staging-rehearsal --state all --head "$ATTEMPT_BRANCH" --json number,isDraft,headRefOid,url
```
   Expected: successful worker exit, exact one-file bytes, completed bounded streams, exactly one matching draft, required CI passed and actually checked out that draft’s exact head, provider-attested shutdown, credentials retired. Independent reviewer recomputes receipt and compares it against current deployment immediately before the real custodian prompt. Reject missing, stale, failed or mismatched evidence. Record proof and decision in #95. A stopped Sandbox alone is insufficient.

6. **Mission 001 → Mission 002 → certification.** After gate 20, re-read the existing `gj87g` disposition, both earlier reservations, branch/PR and journal; obtain the *current* scoped continuation decision. Real mission needs fresh read-only preflight, independent environment approval, Viveca’s real mission signature and owner’s displayed exact nonce. Pin the protected continuation workflow, controller digest, generation, count, real scope and credential versions. The earlier generation-40 commands and nonces are spent. Use only the workflow and custodian invocation issued in the fresh reviewed packet. Expected Mission 001 output: `docs/pbos-missions/MB03-MISSION-001.md` SHA-256 `bc314aa604692bd5545efe8346b1ad41cbddd97c6aa75a9beae75c98e8b6665f`, exactly one draft in Playbook, checked-head CI, cleanup and independent receipt.

   Mission 002 requires a distinct reviewed scope. Run the read-only candidate comparison now or after Mission 001:
```sh
git clone --no-checkout https://github.com/sgwalton87/playbook-platform.git "$RUNBOOK_DIR/platform"
./node_modules/.bin/tsx pbos/tools/mb03-mission-002-publication-preflight.ts "$RUNBOOK_DIR/platform"
```
   Candidate source `1c313d5f1ce98569a2db940ee7a64e311459c1bf`. Resolve any `SCOPE_REVIEW_REQUIRED` before admission. Require fresh reservation, authorization, signer and receipt tied to Mission 002. Independent certification needs **two distinct authorized remote missions**, exact-head CI, complete SELECT/PLAN/BUILD/TEST/VERIFY/DOCUMENT/PROPOSE ledgers, recovery and duplicate prevention, verified cleanup and a separate recorded human certification decision under [issue #95](https://github.com/sgwalton87/PBOS-CORE/issues/95). Two disposable rehearsals do not fulfill that decision.

## If interrupted

A disconnected chat, timed-out CLI or exhausted personal allowance leaves submission outcome unknown. First inspect existing runs, Cloud Run execution/operation, package generation, reservation, lock, worker session, GitHub branch and all PR states. Look up by immutable attempt ID and source. If a provider acknowledgment was lost, recover the existing PR and compare its head/bytes. If execution exists, observe and collect it. If submission is uncertain or any pins differ, stop writes, retire credentials, preserve evidence and record the first failing operation and who must decide. Never reset counts, overwrite seeds, clear leases, replay signatures or delete a draft to make room. A fresh fully approved attempt is required after a spent submission. No production action is part of this handoff.

## Operator command card for gates 20–25

Supply file paths and literal identifiers from the signed-off packet. The variables below are deliberately unset. Validate the rendered executable manifest's hash against the independent decision before use.
```sh
python3 -B containers/mb03-controller/rehearsal_execution_preflight.py --manifest "${MANIFEST:?}" --reviewed-manifest-sha "${MANIFEST_SHA:?}" --live
gh pr list -R sgwalton87/playbook-platform --state all --head pbos/mission-MB03-MISSION-001 --json number,isDraft,headRefOid,url
```
The real branch search returned zero matches on December 6. Gate 21 (C02/C06/F01) needs a forward decision for the spent reservation. Gate 22 (C05) needs preflight against the current pins and accepted gate-20 receipt. Gate 23 (C02/C03/C04) needs the environment reviewer, Viveca and owner. Gate 24 (C06/C07) needs one uniquely bound execution. Gate 25 (E06/E07/E09/E10/G01) needs draft, exact-head CI, cleanup and independent receipt. At the approved future continuation commit, verify the local custody helper before starting the protected window:
```sh
python3 -B containers/mb03-controller/recovery_custodian.py --mission-001-continuation --preflight-only "${CORE_SHA:?}" "${WRITER_VERSION:?}" "${MISSION_PRIVATE_PEM:?}" "${MISSION_PUBLIC_PEM:?}" "${CONTROLLER_DIGEST:?}"
```
Expected local output: “Local recovery preflight passed. No grant issued or signature requested.” This check alone cannot close gate 22. After the separately approved dispatch and matching protected preflight, the same command takes the actual protected workflow run ID in place of `--preflight-only`. The helper checks its compiled writer version; a mismatch requires a reviewed package correction, never a substituted historical version. Enter the displayed mission confirmation and owner nonce only inside the active local prompt. For an interrupted run, use the actual IDs:
```sh
gh run view "${RUN_ID:?}" -R "$R" --json status,conclusion,headSha,url,jobs
gcloud run jobs executions describe "${EXECUTION:?}" --project="$P" --region="$Z" --format='yaml(metadata.name,metadata.uid,status.conditions,status.startTime,status.completionTime,status.failedCount,status.succeededCount)'
```
A future exact dispatch, signing or certification command depends on an approved packet that does not yet exist. Record its command, source SHA, digest, scope, human actors, expiry and expected single count increment in #95 before opening its timed window. Never issue a second dispatch to replace missing terminal output.

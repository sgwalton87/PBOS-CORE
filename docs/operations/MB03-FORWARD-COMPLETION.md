# MB-03 forward continuation: completion sequence

This runbook separates source validation from independent acceptance and live execution. A passing test suite does not create a mission approval, a reservation, a deployment or a certification receipt. The forward execution guard remains closed until the separately reviewed authorization path is approved.

## 1. Validate the implemented source

From the repository root:

```bash
git switch mb03/forward-continuity
git pull --ff-only origin mb03/forward-continuity
npm run verify:mb03:forward
gh pr checks 317 --repo sgwalton87/PBOS-CORE
```

The local command runs TypeScript checking, all forward tests, historical admission and composition regressions, protected-controller tests, and the Python controller suite. It ends with `FORWARD_SOURCE_CHECKS_PASSED` only if every check succeeds. It performs no authenticated cloud operation. If dependencies are absent, run `npm ci --ignore-scripts` first. CI uses Node 22. Python 3 and Ruby are also required; the existing controller tests use Ruby to parse deployment manifests. The command checks these prerequisites before running tests.

The exact-PR-head controller CI job also includes every `tests/mission-forward-*.test.ts` file. Skipped deployment or mission jobs are not execution evidence.

## 2. Complete the remaining acceptance evidence

The seven implementation areas progress together; evidence for one does not substitute for another.

| Area | Implemented validation | Evidence needed for final acceptance |
| --- | --- | --- |
| Rehearsal parity | Required external decision, source-derived policies, distinct signed isolation profiles and independent parity review | A current forward rehearsal receipt, independently reconstructed parity and acceptance of the exact digests |
| Protected admission | Signed external decision and fresh authenticated host observations | Approved final deployment, original mission package, current signature and owner nonce |
| Immutable journal | Allowlisted authenticated generation reads and a create-only successor claim | Real readbacks of all three spent parents and the separately authorized child |
| Coordinator | Fresh authority checks, durable fencing, and one consumed worker permit even under concurrent requests | One authorized execution, without resubmission after uncertain acknowledgment |
| Worker/checkpoint | Signed worker lifecycle, exact output, encrypted checkpoint and receipt-bound fence/version | The actual committed checkpoint, stopped worker and retired credentials |
| Independent delivery | Independent database read/decryption, signed evidence, exact draft bytes/tree and CI on that draft's head | A real forward result receipt and successful required Platform CI |
| Final acceptance | Source checks and independent readback commands | Independent review of the final evidence; no certification is issued by these commands |

The repository does not contain a fabricated forward rehearsal receipt. The existing gate requires the genuine reviewed packet at `infra/mb03/mission-001-rehearsal-receipt.json`, committed as evidence. Old rehearsal acceptance cannot automatically cover a changed controller image or changed policy bytes.

Before any live attempt, the separately authorized rollout must supply an immutable controller image and its verified source commit, a final external decision, a current forward rehearsal receipt and parity review, and the existing signed authorization/custody inputs. The hard execution stop is not an environment toggle. Do not remove it just to make a command pass.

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

The observer uses authenticated GETs and verifies the build artifact's SHA-256 before reading its pinned image. The artifact must still be available. A platform-resolved child image differing from the approved digest is rejected until its mapping is independently supported. The active task's effective configuration must match the approved job; only the signed approval, owner nonce and scoped writer grant are treated as per-execution inputs. Current execution history must prove exactly one new execution after the reviewed baseline.

These names describe a future reviewed deployment contract. This runbook does not create credentials, widen grants, deploy, sign or dispatch.

## 5. Verify a completed, separately authorized forward delivery

The independent verifier additionally requires:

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

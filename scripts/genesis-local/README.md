# Local Genesis proposal worker

This is a draft-only integration. It uses the original Genesis state repository,
mission queue and GitHub gateway. The model ranks eligible functional work and
writes bounded text edits. It has no shell tools. Hosted mission dispatch,
certification, merge and deployment are out of scope.

## Inputs and isolation

Use a fresh, private planning directory created by genesis-cloud-bootstrap.ts.
Run the inbox exporter before making checkout changes. Extra arguments name
previously handled tasks to omit. No credentials or prior code generators are
included in the model context. The candidate file index limits context size
and screens out high-risk areas. Validate the resulting diff independently.

Install the locked dependencies here with npm ci --ignore-scripts. Use the
official Qwen2.5-Coder-7B-Instruct-GGUF q4_k_m file from Qwen on Hugging Face.
The worker checks its SHA-256 before loading. Use a machine with enough local
RAM and disk. From the repository root, with PLAN, WEIGHTS and a disposable
MODEL_HOME set to absolute paths:

```sh
node_modules/.bin/tsx pbos/tools/genesis-inbox.ts "$PLAN"
env -i PATH="$PATH" HOME="$MODEL_HOME" node scripts/genesis-local/propose.mjs "$PLAN" "$WEIGHTS"
node_modules/.bin/tsx pbos/tools/genesis-local-pr.ts "$PLAN" prepare 0
```

The selection and change records include the model digest, seed and prompt
hash. CPU implementations can vary. For a retry provide a numbered
feedback-N.json with diagnostics in the plan directory, then pass N as the
last argument to propose.mjs. Retain all attempts. Start from a clean source
checkout. The publisher never accepts a changed source revision.

Prepare creates a local agent branch, applies the worker output, disables
Vercel Git deployment for that branch and commits the diff. Inspect before
executing generated code. Run validation without live credentials. Record
the exact local commit, validation summary and proof link in checks.json
(fields commit, summary, proof). Those are operator-provided records, not
provider attestations. Only if authorized to publish that exact proposal,
run the same tool with publish, the attempt number and the full commit SHA.
It verifies the diff against the worker response and checks remote lineage
before opening a draft. After an ambiguous push or PR response reconcile
GitHub before proceeding. Do not rerun blindly.

## Automatic correction of component proposals

Run from PBOS-CORE with an isolated planning directory, a clean pinned Playbook checkout and its locked dependencies. Supply a complete component attempt number and a new, unused starting number for repairs.

```sh
env -i PATH="$PATH" HOME="$MODEL_HOME" node scripts/genesis-local/retry.mjs "$PLAN" "$WEIGHTS" 4 10
```

The local worker type-checks the proposed TSX file in memory and compares property expressions rendered as JSX children against the original. It generates feedback from diagnostics, retries up to three times and writes a retry history. A missing search anchor consumes an attempt. Other worker failures stop the run. Use a private plan and a disposable model home. The process needs no GitHub credentials.

A pass only covers the selected file and a narrow preservation check. A property referenced elsewhere could mask a missing field. The checker cannot establish functional correctness or mission completion. It leaves the app checkout unchanged and does not publish anything.

## Bounded safety checklist run

With a fresh pinned plan, an exported inbox and the Playbook dependencies installed, run from PBOS-CORE on Linux with /usr/bin/chromium available.

```sh
env -i PATH="$PATH" HOME="$MODEL_HOME" node scripts/genesis-local/propose.mjs "$PLAN" "$WEIGHTS" autonomous
```

This mode requires two eligible UI profiles. The operator supplies their scope, target files and insertion anchors. The local model chooses a profile and writes literal JSX. It has three attempts to satisfy syntax, content and isolated interactive browser checks. Browser requests are blocked and the catalog response is an empty fixture. The harness uses an empty process.env to load Next client dependencies. Tests do not establish factual accuracy or whole-mission completion.

On success verified.json identifies the attempt for genesis-local-pr.ts prepare. That separate command rechecks the original Genesis queue, adds the release documentation and excludes this branch from Vercel preview deployments. Run the app checks and use the pinned publication step above only for authorized drafts. No scheduler, automatic merge or deployment is included.

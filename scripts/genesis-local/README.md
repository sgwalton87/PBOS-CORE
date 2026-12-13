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

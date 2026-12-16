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

## Dynamic backlog and publication

Run from a pinned checkout with dependencies installed and a new absolute PLAN path. The existing Linux bootstrap rebuilds planning state from Playbook main. The runner reads open and historical Genesis PRs to skip used requirements and active files. The prior SCH-05 template exercise is excluded. It will not dispatch Mission 001 or mark any requirement complete.

```sh
node --test scripts/genesis-local/cycle.test.mjs
node scripts/genesis-local/cycle.mjs "$PLAN" "$WEIGHTS" prepare
```

Use draft instead of prepare only for authorized publication. That mode creates and verifies at most one draft in the same run. A plan directory is single use. On an ambiguous failure inspect the branch and PR before retrying. Existing remote branches block publication. No force pushes or merges. PBOS_OFFLINE_CACHE optionally names a populated npm cache. CHROME_BIN overrides the Linux Chromium path.

The scheduled backlog takes a fresh, receipt-checked inbox and intersects it with the worker's 43-mission plan. The plan supplies identities, order and prerequisites. Only reconciled COMPLETE entries with revision evidence count toward prerequisites. Missing evidence keeps the task on hold. No PR, model output or cached plan status releases a dependency. Open queue missions and open PR paths, including previous names, remain reserved. Reconstruction repeats discovery.

A checklist needs a matching requirement, domain in the path and heading, and a unique best screen. Protected operations such as consent enforcement and record writes are outside its scope. After two identical topic misses the worker parks the screen. It may use the remaining proposal attempt on a different eligible screen. When no screen remains it records no-work.json and produces no payload. Malformed proposals, failed checks and exhausted validation still fail. Keep coverage and rejection records with the private plan.

Run the offline regressions with `node --test scripts/genesis-local/backlog.test.mjs scripts/genesis-local/cycle.test.mjs`. These use synthetic state and model responses. They require no model downloads, provider credentials or dispatch.

From the repository root, `npm run test:genesis` runs all `scripts/genesis-local/*.test.mjs` files with Node's test runner. Vitest excludes this pattern. The preflight command `npm run test:run` runs the Genesis suite first, then the full Vitest suite. A failure in either suite fails the command.

For a hosted run, cycle.mjs prepare and hosted.mjs pack execute with read permissions. Only a small candidate record crosses jobs. A fresh job runs hosted.mjs publish, rechecks eligibility and duplicate claims, reconstructs the source from the approved base and verifies the exact file hash. It requires a scheduled main-branch event to publish. Branch and manual runs cannot publish through that entry point. No model or application code runs in the publisher. Avoid adding credentials to either the prompt or the model environment.

## Scenario disclosures

The development branch also supports a narrow type of context-dependent student guidance. If a compatible scenario requirement and an unclaimed ScenarioLab are present, the selector prioritizes that capability over more checklists. Only the current scenario title and the scholarship estimate are allowed as literal JSX property expressions. The model writes the panel itself. No new calculations, URLs, handlers or custom scripts are permitted.

The candidate must bind both values, avoid hard-coded amounts, and tell students that estimates are not guaranteed awards or financial advice. Automated text checks cannot certify expert review. The browser exercises the existing scenario controls with pointer and keyboard input and compares panel text with the visible metric and selected title. These checks run in isolation and do not establish production readiness.

Hosted execution remains pinned to its workflow revision. Publishing PBOS-CORE code on the development branch does not automatically update the scheduled worker.

## Parallel collection search

The original CPU proposal worker has a collection mode. The allowlist in collections.mjs limits which screens and existing display fields are eligible. The local model supplies the search expression and copy. The runtime supplies the shared control, result count and reset behavior. A closed expression grammar rejects executable extensions, arbitrary markup and access to other fields.

The Playbook scheduler calls queue.mjs plan against main. Each selected screen gets a separate job and clean checkout. Validation checks real route components with fixture data and blocks external browser traffic. The separate writer checks main and the proposal digest again and only creates a new draft branch. It requires the Playbook queue preview exclusion. The worker never approves a PR or deploys. A failed PR creation after a push can leave a branch requiring reconciliation.

Run node --test scripts/genesis-local/collections.test.mjs for queue and expression checks. Run GITHUB_OUTPUT=/tmp/pbos-plan.txt node scripts/genesis-local/queue.mjs plan /path/to/playbook /tmp with gh read access to inspect eligible screens. No work is selected once the allowlist has been exhausted.

## Finding availability work in Playbook

The planner scans top-level client pages and follows literal API fetches into authenticated GET handlers. It compares the list response, client row types, rendered fields and existing controls. It proposes a draft when a loaded capacity/count pair or inventory/coin price pair has no availability control. This is a source heuristic. It does not imply a requirement was assigned or completed. Unsupported patterns and existing claims are skipped.

The CPU model supplies a comparison and label. The integration combines the returned rows with a calculated hasAvailability flag, a local checkbox and tests. The runtime does not add queries, change membership or redemption behavior, or authorize writes. Browser validation compiles the GET handler with a simulated database and renders its response in the page. The route tests also cover signed-out requests and failed reads. The planner and writer use the same path set and compare a digest across all three files. Each hourly batch attempts up to ten distinct missions with four concurrent workers. Pending review count does not limit selection. The planner paginates open PRs and checks changed file counts before excluding claimed paths. Missing inventory stops selection.

Run node --test scripts/genesis-local/availability.test.mjs scripts/genesis-local/collections.test.mjs for offline coverage. For availability-browser.mjs, pass the app checkout, mission ID and plan folder. Use NODE_PATH pointing to the app node_modules so the temporary handler can load next/server. The script expects Chromium and Playwright.

### Recommendation choices and missed schedules

The ARCH-08 adapter reads the traceability matrix and checks three known recommendation lists. The model supplies the transition and button labels. Only the reversible selection expression and allowlisted verbs pass reconstruction. The browser exercises the actual components at two widths, including undo and a role switch. Network Intelligence uses demonstration data. This partial implementation never edits, shares or persists decisions and cannot close ARCH-08 by itself.

The scheduled planner needs actions read permission to inspect the same workflow's recent build jobs. A serialized recovery check skips another batch within 60 minutes of a scheduled build. A missing tick, failed plan or empty plan permits a fresh inventory. Incomplete run history fails closed. No compatible work is reported as idle. Setup branch validation and manual runs cannot create drafts. GitHub must still deliver events and permit draft creation.

### On-demand Playbook builds and interactive review

PBOS Engineering · December 14, 2026

Use the [one-shot runner](run-once.mjs) from a trusted, dedicated, clean checkout of Playbook main with dependencies already installed. Use an absolute path to the pinned model and a new output directory outside Playbook. The runner uses the original planner, CPU model, change validators, browser checks and fingerprint packaging. It leaves the checkout changed for inspection. Use a fresh checkout for another run. No scheduler is required.

```sh
node scripts/genesis-local/run-once.mjs "$PLAYBOOK" "$WEIGHTS" "$OUTPUT"
```

The default builds the first two compatible unclaimed tasks at most. With no compatible work the receipt says idle. The command does not provision infrastructure or call paid inference. The local build environment contains no GitHub token. Configure Git author and privacy settings before publication. Only append `--open-drafts` when the operator has authorized draft creation. That mode uses the existing GitHub CLI login for separate branches based on the same main revision, rechecks eligibility and refuses branch reuse. The batch runs lint, tests and build together. CI checks each draft independently. These are operator-started runs. Scheduled job permissions and event checks remain unchanged.

Inspect receipt.json, lint.log, test.log, build.log and each task directory. If a write fails after a branch push, reconcile the recorded commit and any existing PR before attempting another run. Nothing here merges or deploys.

The [interactive reviewer](preview.mjs) bundles ten specific Playbook views. This edition expects the two ARCH-08 controls in the checkout plus the exact Git revisions for the Albums and Recruiting drafts available locally. The last six views correspond to the [December 14 release](../../docs/operations/genesis-proposals/six-live). Reconcile release labels and sample records before reusing this edition with a different release. Build only from inspected source. The output is a self-contained HTML file with sample records. Authentication, navigation, external requests and persistence are intentionally unavailable. Use a dedicated empty preview directory.

```sh
node scripts/genesis-local/preview.mjs "$PLAYBOOK" "$PREVIEW" "$ALBUMS_SHA" "$RECRUITING_SHA"
node scripts/genesis-local/preview-check.mjs "$PLAYBOOK" http://127.0.0.1:3000/
```

Serve the preview directory on the chosen private port before running the second command. It checks the download and exercises the controls at phone and desktop widths. Keep the preview separate from signed-in production acceptance.

### RES-04 and the eleventh preview

The on-demand worker also reads RES-04. When its row is open and the original opportunity toolkit still matches, PBOS asks the local model for the section filter and three guidance prompts. A restrictive validator checks those values before the worker fills the [editor template](resume-component.txt). The draft starts from blank fields. It never imports sample claims. A student can select, order and edit seven sections and download the visible text. Leaving clears the draft. This is partial support. It provides no verification, persistence, automatic tailoring or PDF generation.

[Browser checks](resume-browser.mjs) exercise reordering, hiding, restoration and the downloaded contents. The preview bundle automatically adds a résumé tab when the checkout contains the editor. To preview the separate recommendation drafts at the same time, supply the full Role Intelligence and Network Intelligence commit hashes after the two collection hashes. The local repository must contain those commits. The offline HTML ships with sample records only. It excludes personal entries.

### Career comparison and the running checklist

PBOS Engineering · 2026-12-14

[Local UI missions](missions.mjs) register discovery, model instructions, reconstruction and review scope together. The on-demand runner supports CAR-04 when the matrix still identifies reversible goals as incomplete, the Career Journey document points to the route, and the page remains compatible and unclaimed. The model supplies comparison prompts and a validated history transition. The editor template supplies the form and undo, redo and download actions. The draft is local to the tab. A choice stores a copy, so editing an input cannot silently change an existing goal. The previous FirstJourney view uses demonstration data and remains separate. This change does not establish a durable career history.

The [progress snapshot](../../docs/operations/playbook-progress/README.md) is generated after on-demand runs, including idle runs. The snapshot is written to the local PBOS-CORE checkout. Set PBOS_PROGRESS_DIR to use another designated directory. Keep the previous JSON to retain tracking of merged or closed queue PRs. To refresh without building, run from PBOS-CORE with the current Playbook main commit available locally and GitHub CLI authenticated.

```sh
node scripts/genesis-local/progress.mjs "$PLAYBOOK" docs/operations/playbook-progress
node scripts/genesis-local/review-report.mjs
```

For multi-file PRs #380–387, `launch-reviews.json` pins the PR number, branch suffix, full head commit and sorted file paths. The report withholds suggested wording on any mismatch, pending checks or conflicting changes. After a new commit, inspect the new diff before updating the entry. Never regenerate pins from unreviewed branch heads during a report run. The reviewer must inspect the diff and use GitHub's approval action. Approval covers the named commit only and excludes deployment.

The report reads GitHub and public production bundles. It never posts approvals, merges, deploys, enables timers or starts a model. The server-rendered HTML must identify a deployment, and a route-specific bundle must contain the expected implementation markers before a tracked release can be green. This establishes code delivery only. A failed probe blocks confirmation and does not by itself prove an outage. An approved or merged PR does not prove a live release. The launch list uses the original planner against the Git tree for main. A neutral eligible row means dependencies are complete, not that a worker is running.

Commit the refreshed snapshot to share it through GitHub. Serve progress.html beside the interactive index.html for the preview. A snapshot is timestamped and does not update itself while idle. The preview accepts an additional full résumé commit after the Role and Network Intelligence revisions. A compatible local journey page adds the Career Paths tab.

### Delivery planning and operator-run selection

[The 43-mission plan](../../docs/operations/playbook-progress/mission-plan/README.md) is a dated engineering proposal. Each tab-separated row in work.tsv specifies the code, wave, suggested prerequisites, first change and acceptance evidence. To regenerate the snapshot from a verified Playbook revision, run the following from PBOS-CORE with the local dependencies installed.

```sh
node scripts/genesis-local/mission-plan.mjs "$PLAYBOOK" "$(git -C "$PLAYBOOK" rev-parse origin/main)"
node --test scripts/genesis-local/*.test.mjs
```

Publishing a new plan requires reconciling any change in the eligible ID set. The operator-run queue compiles the canonical planner against its current base and ranks recognized requirement tasks in plan order. The additional sequenceAfter fields apply to the full engineering deliverable. They do not prevent a small independent UI change. Collection and availability discovery are separate. Existing duplicate and file ownership checks still apply. The scheduled workflow remains disabled and has no new dependency on the local planner.

Registered requirement work currently covers parts of ARCH-08, RES-04, CAR-04 and CAR-05. A registered capability still needs a matching source file and an unclaimed change. CAR-05 checks for the merged comparison UI, then asks the local model for an evidence predicate and two messages. The worker validates the expression and wording and inserts them at two known locations. This does not verify a credential, grant permission, or complete CAR-05. No unsupported mission is executed from prose.

### Model-written edits to local draft editors

This operator-run path asks the pinned local model to choose a mission and write a complete JSX paragraph. Discovery uses the canonical planner, matrix headings, actual text-export components and open PR paths. It excludes prior branches before proposing work. A matching domain is only a candidate. A human still checks whether the proposed behavior makes sense. Scheduled workers are unchanged.

Run with absolute paths for PLAYBOOK (a disposable Playbook checkout at current public main), WEIGHTS and OUT (a new private directory outside that checkout). Use the installed dependencies in both repositories. Start in scripts/genesis-local.

```sh
node free-edit.mjs "$PLAYBOOK" "$OUT"
env -i HOME="$OUT" PATH="$PATH" node propose.mjs "$OUT" "$WEIGHTS" free-edit
node inspect-edit.mjs "$PLAYBOOK" "$OUT"
```

If inspection or behavior fails, keep the failed attempt. To reuse its selection, run `node retry-edit.mjs "$OUT" "$NEXT" "$FEEDBACK"` and repeat proposal and inspection using NEXT as OUT. Add `--keep-anchor` only if the insertion location was correct. Up to three guided corrections are supported. Inference receives no GitHub credentials. It has no shell or remote model tools. Static inspection only stages a file outside the repository. Check the complete candidate diff before using its SHA-256.

```sh
node check-edit.mjs "$PLAYBOOK" "$OUT" "$DIGEST"
node draft-edit.mjs "$PLAYBOOK" "$OUT" "$DIGEST" --open-draft
```

The validator requires a registered browser suite. RES-06 is currently the only registered suite for this new path. A separate suite must cover new behavior before publication. Validation temporarily uses the inspected candidate, restores original source, and checks browser behavior, lint, tests and production build. The publisher rechecks eligibility, open claims, main, preview exclusions and the digest. It builds an isolated Git index containing one modified tracked file and requests a draft PR. Keep receipts private until checked. Never use an untrusted receipt directory. No merge, production credentials, hosted model or release is part of this path.

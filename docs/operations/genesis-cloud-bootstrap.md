# Genesis on Linux

Use a clean PBOS-CORE checkout with Node 24, npm, Git, and read access to
sgwalton87/playbook-platform. The initial migration runs the same
ensureReadinessQueue function as the Genesis CLI. It does not enroll an
operator, start the execution loop, invoke Codex or publish application changes.

Choose a private parent directory on persistent storage outside both repositories.
Set PLAN to a new absolute child path, and PLAYBOOK_SHA to the expected 40-character
commit on Playbook main. Never point PLAN at the operator's PBOS_STATE_HOME.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node_modules/.bin/tsx pbos/tools/genesis-cloud-bootstrap.ts "$PLAN" "$PLAYBOOK_SHA"
```

The command creates a shallow clone, a planning state file and a receipt.
Existing paths are rejected. An interrupted directory is not a completed run.
Keep it for diagnosis and use a fresh path on retry. The receipt binds the
state bytes to a source revision. Retain it separately for integrity checks.

For a historical comparison, supply LEGACY_INDEX as the path to a private JSON
object mapping mission IDs to statuses. Exclude credentials, grants, sessions
and raw state. Run in a separate process to reopen the planning state.

```sh
node_modules/.bin/tsx pbos/tools/genesis-cloud-reconcile.ts "$PLAN" "$LEGACY_INDEX"
```

Keep the comparison private. A missing checklist item is unresolved until
its disposition is established from repository evidence. Preserve historical
worktrees and execution records separately. Before execution, reconcile
outstanding validation records with GitHub and bind fresh operator authority
to a dedicated worker. A planning snapshot cannot establish dispatch authority.

## Build and proposal modes

On a disposable Linux runner, `bash scripts/genesis-build-playbook.sh` resolves
Playbook main, plans in a fresh private directory, runs the locked Next.js
build without deployment credentials, checks the revision again, and prints
the manifest digest. The branch workflow is limited to changes to the build
script, bootstrap or workflow itself. It does not watch the Playbook repository.
The temporary directory is discarded with the runner.

When the next planned task is 048-canon-design, run
`node_modules/.bin/tsx pbos/tools/genesis-design-proposal.ts "$PLAN"`
against an existing planning directory to write route-map.proposed.md once.
This calculates the projected mapping from committed inputs. It retains
unmatched old rows for reconciliation. No changes are applied to Playbook and
the proposal grants no completion credit or mission authority.

## Scholarship Finder feature proposal

On the migration branch, the build script now runs the bounded SCH-05 generator
between queue initialization and compilation. It selects the eligible requirement
supported by the template, writes a local Playbook branch through the original
Git gateway, and checks the resulting diff against genesis-proposals/sch-05.patch.
A mismatch stops the build. The patch is an expected result, never a generator input.
The script runs the Scholarship Finder interaction and catalog checks on that branch
before building. The local branch is discarded with the runner. This mode creates
no Playbook PR, uses no model or mission credentials, and does not certify SCH-05.

The [phone](genesis-proposals/sch-05-mobile.png) and [desktop](genesis-proposals/sch-05-desktop.png)
images show the isolated component with sample data and system fonts.
The browser check uses the actual generated React component, blocks network
access and checks selections, reset and horizontal bounds. It does not verify
the authenticated shell, a real sponsor listing or final scholarship eligibility.

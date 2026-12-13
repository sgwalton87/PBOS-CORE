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

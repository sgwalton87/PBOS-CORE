# MB-03 exact-attempt runtime-object IAM verification

## Purpose
A separately-reviewed **read-only** Cloud Run Job can use the already-existing
`pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com`
service account's default identity to call the Cloud Storage JSON API
`testIamPermissions`. No user impersonation grants, object writes, secret
access, Genesis changes or original protected job updates are necessary.

## Prerequisites and review gate
- Independent engineering/security review of the exact build/source SHA,
  deployment config, and read-only scope.
- Separate authorization for creation and execution of the **disposable
  nonmission probe**. This is **not** Mission 001 authority.
- An approved staging administrator must verify the service account can be
  bound to the new job and the service account does not have unexpected
  project-wide access. Do not expand IAM to make the checker pass.
- Pin the built OCI digest, not a mutable image tag, and record it in the
  review receipt. This job must run in `pbos-genesis-staging/us-west1`.

## Build, deploy and run (only after those gates are satisfied)
From the PBOS-CORE checkout, use a staging-only isolated build context that
contains the Dockerfile and Python source, plus the three tracked nonsecret routing/synthetic fixture files explicitly copied. No original Genesis records or private local files.
The exact reviewed image must be published to an approved staging-only
artifact registry. Set `IMAGE` to its verified immutable digest.

Proposed **new job** name:
`pbos-mb03-runtime-iam-audit-1de355a4`

Service account:
`pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com`

Entrypoint:
```text
python3 /app/containers/mb03-controller/runtime_object_iam_probe.py
 --attempt-nonce 1de355a4-a25a-44bd-8086-ba546b5613b0
 --neighbor-attempt-nonce 9397d8a8-a7d8-4274-a72b-7f7490fb2543
```

Single task, concurrency 1, maximum retries 0, no mounts, no secrets, no
extra IAM grants, no mission approval environment variables. The review must
confirm a strict execution timeout and egress to only metadata and
`storage.googleapis.com` where enforceable.

Run once and collect only the resulting structured permission matrix,
authenticated runtime principal, immutable image digest, Cloud Run execution
ID, and a provider log URL. **Do not publish access tokens or raw credentials.**

## Decision rules
- Each `CAN_ACCESS` claim requires an actual 200 JSON API response under the
  expected runtime identity that includes the exact requested permission.
- Each forbidden action must be excluded by the same provider method.
- HTTP 403/404/405, malformed data, identity mismatch, missing permission
  results, and unknown/unavailable tests are **BLOCKED**, never success.
- The API may not substantiate a prospective object-create permission for a
  nonexistent object. In that case the result remains **BLOCKED**, and a
  separately authorized non-Genesis disposable write probe may be needed.
- Passing this probe does **not** authorize protected execution, mint tokens,
  sign, consume a nonce or journal, or certify MB-03. Independently review
  its receipt before Gate A is marked VERIFIED.
- Original Genesis, production, and protected rehearsal jobs are unchanged.

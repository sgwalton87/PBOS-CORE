# MB-03: evidence-based object-write verification decision

Scope: MB03-MISSION-001, attempt 1de355a4-a25a-44bd-8086-ba546b5613b0.
Actual staging runtime principal:
pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com.
Pinned original Core: cafa7f12ad00f8e8bd9bd4bf07854a8fdf6bd8f4.
Isolated Cloud Run job execution:
pbos-mb03-runtime-iam-audit-1de355a4-prg7h.
Result: exit 1, generic BLOCKED receipt, no detailed failure stage.

Direct authenticated project-owner reproduction: JSON object
testIamPermissions with storage.objects.create returned HTTP 400
Invalid argument on exact object paths; object-read and bucket-read
permission tests returned HTTP 200. This was NOT performed under
the runtime service account and does not prove any runtime denial.
The prior 6/6 structural positive and 13/13 structural negative
policy findings remain structural evidence only.

Engineering remedy: disallow that ineffective create-permission API
for the exact Generation-50 matrix before any token/network activity.
Named failure stage PROVIDER_METHOD_PREFLIGHT, reason code
OBJECT_CREATE_TEST_UNSUPPORTED_FOR_EXACT_PATH. Never report a grant
from an unsupported method or label a 400 as a denied permission.

The distinct next infrastructure gate is a PRE-APPROVED provider-backed
proof: either a demonstrated nonmutating object-create test for the
exact principal, policy and object paths, or a separately authorized
disposable create-if-absent write in a reviewed nonmission prefix.
Any write proof must explicitly prohibit touching Mission 001 state,
lock, journal reservation, original Genesis or any neighboring attempt;
require a negative adjacent-path denial; emit a nonsecret provider
receipt; and define separately authorized cleanup. Creation under
the existing evidence-only prefix will not, by itself, prove
effective create on the reserved state/lock/journal paths. The
independent reviewer must resolve that remaining proof obligation;
otherwise Gate A is BLOCKED.

The previous read-only one-shot authorization is exhausted. This
change DOES NOT authorize another Cloud Run execution, create
objects, modify IAM, mint credentials, sign, dispatch Mission 001,
or certify MB-03.

Receipt: https://github.com/sgwalton87/PBOS-CORE/issues/95#issuecomment-7596450260

# MB-03 Generation-50 exact-creation session proof — security review

## Objective
Replace unsupported JSON object-level create test with a bounded
provider-backed method under the existing exact staging service account.
This is a PROPOSED method and has NOT been authorized or executed.
The previous one-shot GET-only permission probe has already been consumed.

Project: pbos-genesis-staging, region: us-west1.
Attempt: 1de355a4-a25a-44bd-8086-ba546b5613b0.
Neighbor: 9397d8a8-a7d8-4274-a72b-7f7490fb2543.
Principal: pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com.
Pinned source: cafa7f12ad00f8e8bd9bd4bf07854a8fdf6bd8f4.
Reviewed existing live state generation: 1796885104160993 (must recheck).
Neighbor state generation: 1796753211994893 (must recheck).

## Exactly what is proposed
The canonical plan contains 24 checks. Twelve non-CREATE permissions
use the supported existing read-only JSON testIamPermissions API
and must all pass before a session is attempted.

Before initiating any CREATE session, the executable must use the runtime service account's existing object-read permission to GET the current attempt's state object metadata, confirm its exact identity and generation `1796885104160993`, and stop on drift, unavailable metadata, or identity mismatch. This is a live, read-only preflight inside the executable. The neighboring attempt's generation cannot be verified under the restricted runtime identity and still requires a separate, fresh owner-authorized preflight readback before launching the job; the executable does not claim to replace that external gate.

Twelve CREATE permissions:
Allowed indices: 1,3,7,9
Forbidden indices: 10,12,13,17,18,20,22,23

For each creation case the module issues only:
1. POST to the GCS JSON resumable upload session initiation endpoint,
   with exact object name and ifGenerationMatch=0 for absent
   targets, or the readback pinned generation for existing state.
   The POST contains only metadata and no object data.
2. If the expected permission is ALLOW, require HTTP 200, validate
   a session Location bound to the exact GCS host and bucket,
   immediately DELETE that session, require HTTP 499.
3. For expected DENY, require HTTP 403 and no session.
4. Unexpected accepted forbidden sessions are immediately cancelled;
   the entire proof BLOCKS. Any 400/404/405/412, missing location,
   inability to cancel or wrong principal BLOCKS with exact case ID.

No PUT, data upload, object DELETE, GCSFuse mount, model call,
credential issuance, Genesis read/write, protected journal claim or
Mission 001 dispatch occurs in this source. Session URIs are
sensitive bearer capabilities, never logged or persisted.
Cancellation failures are an explicit security incident requiring
follow-up, and no success is claimed.

Only completed resumable uploads appear as Cloud Storage objects.
Google Cloud docs on session creation and cancellation:
https://cloud.google.com/storage/docs/resumable-uploads
https://cloud.google.com/storage/docs/performing-resumable-uploads
https://cloud.google.com/storage/docs/json_api/v1/objects/insert

## Independent review and separate authorization required
- Verify exact source/24-case matrix, pinned principal, state
  generations, eligible service-account permissions, container image.
- Confirm the provider actually evaluates object-name conditions at
  session initiation, not merely bucket context. Documentation alone
  does not prove the exact provider behavior.
- Pre- and post-execution provider metadata readback must confirm
  state, lock, journal, package, evidence and neighbors unchanged.
- Require exact immutable digest, one Cloud Run task/parallelism,
  zero retries, bounded timeout, no secret env or mounts.
- Record new distinct Executive one-shot approval for this session
  operation; DO NOT reuse the exhausted GET-only authorization.

Even 24/24 provider results require independent Gate A review;
credentials, signer custody, nonce/lease/journal, Mission 001
one-shot authorization and MB-03 certification remain separate.

Never grant broader IAM or impersonation, upload object bytes,
enable protected flags, modify original Genesis, or deploy production.

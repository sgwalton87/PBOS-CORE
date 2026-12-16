# Private post-execution collection

The [read-only collector](retrospective.ts) runs on a separately reviewed host as
`pbos-mb03-a1-reader@pbos-genesis-staging.iam.gserviceaccount.com`. Its provider
access consists of read-only operation and execution lookups. Its database role
`mb03_a1_reader` has schema usage and execution of `review_admission`,
`review_evidence` and `review_mutation_responses` only. Install
[retrospective.sql](retrospective.sql) after the other two SQL sources under the
same controlled NOLOGIN owner. The independent reader must have an existing
private database binding and an encrypted, owner-only evidence directory.

The command below is for the authorized independent reader after an attempt.
Supply the historical issuer manifest, signed package and **public** custodian key.

```sh
node --import tsx scripts/mb03_review/a1/retrospective.ts \
  "$manifest_file" "$new_private_record" "$signed_package" "$custodian_public_pem"
```

The collector takes one database snapshot and requests only the original operation
and its exact execution. The private file is created exclusively with mode 0600.
It contains private provider records. Keep it out of Git, tickets and public logs.
Preserve any partial output under its original name. A second, read-only collection
uses a fresh destination and retains its own collection time.

Exit 0 requires a matching successful execution and archived package verification.
Exit 2 means the collector preserved a partial, failed or inconclusive result.
For an interrupted handoff only, omit the final two arguments to collect a partial
record. Such a record always has `packageVerified=false`. Exit 1 indicates that
collection or persistence could not complete. The CLI cannot issue a dispatch or
repair an ambiguous binding. The independent verifier must establish archive
provenance, provider audit correlation, worker output, retirement, actual cost,
exact draft and CI, and all unexercised boundaries before disposition. The
correlation field describes the Cloud Run outcome alone.

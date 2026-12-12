# Isolated storage verification

The test runs the rehearsal state, retained evidence and dispatch journal writers against [fake-gcs-server v1.56.1](https://github.com/fsouza/fake-gcs-server/releases/tag/v1.56.1). GitHub Actions verifies the Linux x86-64 distribution archive. The launcher independently checks the executable digest. Each run uses a new in-memory process on an ephemeral IPv4 loopback port, an empty temporary directory, a synthetic attempt and an environment without inherited cloud configuration. The local transport drops the synthetic bearer and refuses redirects. Production routing code is unchanged.

## Reproduce

Use Node 22 or 24, Python 3 and locked dependencies installed with npm ci --ignore-scripts. Follow the [workflow](../../.github/workflows/mb03-loopback-storage.yml) for the pinned download and checksum. From the repo root run the following twice.

```sh
python3 -B scripts/mb03_loopback/run.py /path/to/fake-gcs-server
```

A successful run prints one JSON report only after the emulator has exited and the temporary files have been removed. The 14 entries count application transport observations, excluding seed writes, independent inspections and synthetic journal metadata. Different runs should have different generations. The repeated evidence submission deliberately reuses the same prepared bytes within a run.

| Check | Required observation |
|---|---|
| Absent evidence | Media POST with match zero creates the exact bytes. Suppress the first acknowledgment and require GET reconciliation without an automatic retry. |
| Duplicate evidence | A deliberate second submission receives 412 and reads back identical bytes at the unchanged generation. |
| Current state | Acquire a lock, replace using the observed generation, read back changed bytes and generation, confirm lock removal. |
| Stale state | Reuse the old generation, require 412, unchanged state and release of the acquired lock. |
| Denied destination | Inject 403 in the test transport, require refusal after one attempt and confirm absence before and after. |
| Other owner's lock | Seed a lock, require 412 and verify no state write or release, with both objects unchanged. |
| Journal replay | Create a synthetic reservation once. Require 412 on replay and unchanged bytes and generation. |

The 403, mount mirror, journal retention metadata and dropped acknowledgment are synthetic. The emulator provides HTTP storage and generation responses. Neither source establishes actual IAM, bucket retention, FUSE behavior or Google Cloud precondition semantics. Never use this report as a provider archive, signed receipt, authorization or evidence of live execution. No production or staging resource is required.

## Separate live verification proposal for independent review

Before any provider run, the staging IAM administrator should identify disposable nonmission resources, a dedicated identity, precise test names, permitted operations, expiry and cleanup ownership. The reviewer should confirm that no protected destination or mission identity is accessible and that the collection method can authenticate the results. Obtain separate approval for the exact fixture and run. Stop if isolation, request correlation or cleanup is uncertain.

Collect provider request references and before/after bytes and generations for the five media checks. A denial needs explicit permission evidence. Verify teardown independently. Even a successful disposable provider run leaves the 24 protected destination decisions and independent admission review outstanding.

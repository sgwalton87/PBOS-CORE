# Independent review of the replacement MB-03 staging signer

**Pending Black Magic’s independent review.** On November 30, 2026 the Executive Director authorized Viveca Walton to create one replacement Ed25519 key under her exclusive encrypted custody. This registration concerns `viveca-walton`, staging only, for `MB03-MISSION-001` and `MB03-MISSION-002`. Activation requires a subsequent executive decision. Each mission still requires its own valid approval. [PBOS-RCC-001 Decision Log, row 28](https://docs.google.com/spreadsheets/d/12ALDMBbQOPIT9lGSzT-RfqY5S_TMdtPO4Wwi00Xo0kI/edit#gid=610008&range=A28:F28)

| Evidence | Value |
| --- | --- |
| Proposed public SPKI SHA-256 | `44f5ac7bb1e41e9f979ca0733a3eae1b73bf4745151f1071c7dfda630da0e99a` |
| Previous public SPKI SHA-256 | `db04246cbc743ba2c75652de473ea3aba8e558f954826dd6e30d8bd0425bcff0` |
| Challenge SHA-256 | `33e4af6feefe3d7a1a0fa0c17bfb9d58c9c025350d8241804279a41da232461a` |

The previous staging public-key secret version 1 was disabled. Secret Manager denied a subsequent read with HTTP 400 `FAILED_PRECONDITION` because that version was disabled. The public challenge in this directory has a distinct custody-check label and is outside every mission approval schema. Its signature verifies under the proposed key. The custody helper checked the mounted image’s encryption and exact mount. The reviewer must confirm the custodian’s identity, exclusive control and recovery arrangements directly with Viveca. Cryptographic possession evidence alone cannot establish those facts. [Original registration](https://github.com/sgwalton87/PBOS-CORE/pull/140)

## Reproduce the public checks

Use OpenSSL 3 and Bash at this directory on the reviewed commit. These commands use only the three public artifacts.

```bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -f "$tmp/signature" "$tmp/changed"; rmdir "$tmp"' EXIT
test "$(openssl pkey -pubin -in public.pem -outform DER | openssl dgst -sha256 -r | cut -d' ' -f1)" = 44f5ac7bb1e41e9f979ca0733a3eae1b73bf4745151f1071c7dfda630da0e99a
test "$(openssl dgst -sha256 -r challenge.txt | cut -d' ' -f1)" = 33e4af6feefe3d7a1a0fa0c17bfb9d58c9c025350d8241804279a41da232461a
openssl base64 -d -in signature.b64 -out "$tmp/signature"
test "$(wc -c < "$tmp/signature" | tr -d ' ')" = 64
openssl pkeyutl -verify -pubin -inkey public.pem -rawin -in challenge.txt -sigfile "$tmp/signature"
{ cat challenge.txt; printf 'changed\n'; } > "$tmp/changed"
if openssl pkeyutl -verify -pubin -inkey public.pem -rawin -in "$tmp/changed" -sigfile "$tmp/signature"; then
  echo "Unexpected acceptance of an altered challenge" >&2
  exit 1
fi
```

Review the public fingerprint against a value obtained independently from Viveca. Preserve the old registration and historical receipts. This evidence-only change has no runtime bindings, mission approvals or deployment actions.

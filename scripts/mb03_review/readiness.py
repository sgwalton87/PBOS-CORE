"""Produce a non-executable collection worksheet. No credentials or network."""
import hashlib
import json
import provider_evidence_review as review


def worksheet():
    rows = []
    for i, row in enumerate(review.plan()):
        name = row["object"]
        pending = bool(name and name.endswith("0"*64))
        rows.append(dict(index=i, bucket=row["bucket"], permission=row["permission"],
                         target=None if pending else name, needsRetainedDigest=pending,
                         expected=row["expected"], providerDecision=None))
    if len(rows) != 24 or [r["index"] for r in rows if r["needsRetainedDigest"]] != [6, 7, 13, 14, 22]:
        raise ValueError("Review changed plan before collection")
    media = []
    for i, (_, _, status, _) in enumerate(review.MEDIA):
        body = json.dumps({"case":"ABBCC"[i]}, separators=(",", ":")).encode()
        media.append(dict(target="fixture-01/" + ("denied.json" if i == 4 else "state.json"),
                          body=body.decode(), sha256=hashlib.sha256(body).hexdigest(),
                          match=["0", "0", "G1", "G1", "0"][i], expected=status, observed=None))
    return dict(scope=review.SCOPE, protected=rows, disposable=media, authorizedToExecute=False,
                registeredOwners={k:v["owner"] for k,v in review.TRUSTED_KEYS.items()},
                reviewerAccount=review.REVIEWER, protectedAdmission="BLOCKED")


if __name__ == "__main__":
    print(json.dumps(worksheet(), indent=2))

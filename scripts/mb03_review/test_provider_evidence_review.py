"""Synthetic fixtures only. No live trust entries."""
import hashlib
import io
import json
import tempfile
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

import provider_evidence_review as v

SOURCE = b"synthetic-only"
STAMP = "2026-12-12T20:00:00Z"
NOW = int(v.evidence_time(STAMP))


BODY = json.dumps(dict(schema="mb03.retained.v1", bucket=v.plan()[7]["bucket"],
                       evidencePrefix=v.plan()[7]["object"].rsplit("/", 1)[0], job=v.REHEARSAL_JOB,
                       execution=v.REHEARSAL_JOB+"-fixture", preparedAt=NOW*1000,
                       retainUntil="2027-03-12T20:15:00.000Z", value={"fixture":True}),
                  sort_keys=True, separators=(",", ":")).encode()


def fixture(body=BODY):
    content = hashlib.sha256(body).hexdigest()
    decisions, media = [], []
    for i, row in enumerate(v.matrix(content)):
        allowed = i < 10
        row["decision"] = row.pop("expected")
        decisions.append(dict(row, reference=f"auth-{i}", time=STAMP,
                              reason="GRANTED" if allowed else "PERMISSION_DENIED"))
    for i, (target, match, status, outcome) in enumerate(v.MEDIA):
        media.append(dict(protocol="objects.insert/media", fixture=target, match=match,
                          ifGenerationMatch=["0", "0", "4", "4", "0"][i],
                          status=status, result=outcome, before=[None, "4", "4", "5", None][i],
                          after=["4", "4", "5", "5", None][i], reference=f"media-{i}", time=STAMP))
    return dict(scope=v.SCOPE.copy(), context="b"*64, policy="c"*64, evidence=content,
                state=v.STATE_GENERATION, neighborState=v.NEIGHBOR_STATE_GENERATION,
                observed=STAMP, expires="2026-12-12T20:15:00Z", decisions=decisions, media=media,
                source=hashlib.sha256(SOURCE).hexdigest())


def sign(role, payload):
    # Ephemeral fixture key. No private material leaves this subprocess.
    js = """
    const {generateKeyPairSync, sign} = require("node:crypto");
    const {privateKey, publicKey} = generateKeyPairSync("ed25519");
    const x = publicKey.export({format:"jwk"}).x;
    console.log(JSON.stringify([Buffer.from(x,"base64url").toString("hex"),
        sign(null,Buffer.from(process.argv[1]),privateKey).toString("hex")]));
    """
    public, signature = json.loads(subprocess.check_output(["node", "-e", js, v.signing_message(role, payload)]))
    return dict(owner="github:359396399" if role == "reviewer" else "fixture-validator",
                publicKey=public, validFrom=STAMP, validUntil="2026-12-13T00:00:00Z"), signature


class Review(unittest.TestCase):
    def setUp(self):
        self.p = fixture()
        self.key = v.digest(self.p)

    def test_no_self_certification(self):
        self.assertEqual(v.TRUSTED_KEYS, {})
        result = v.review(self.p, SOURCE, NOW, BODY)
        self.assertFalse(result["effectiveObjectWriteVerified"])
        self.assertFalse(result["authorizedToExecute"])
        self.assertEqual(result["status"], "MISSING_VALIDATOR_RECEIPT")
        with self.assertRaisesRegex(ValueError, "RECEIPT_FIELDS"):
            v.review(self.p, SOURCE, NOW, BODY, {"keys": {}})
        self.p["pins"] = {}
        with self.assertRaisesRegex(ValueError, "PACKET_FIELDS"):
            v.review(self.p, SOURCE, NOW, BODY)

    def test_separate_decisions_and_binding(self):
        validator = dict(packet=self.key, time=STAMP, verdict="AUTHENTICATED_ALL_24_AND_5")
        vk, validator["signature"] = sign("validator", validator)
        reviewer = dict(reviewer=v.REVIEWER, issue=95, comment=1, packet=self.key,
                        validator=v.digest(validator), verdict="ACCEPT_STORAGE_EVIDENCE", time=STAMP)
        rk, reviewer["signature"] = sign("reviewer", reviewer)
        receipts = dict(validator=validator)
        with self.assertRaisesRegex(ValueError, "UNTRUSTED_VALIDATOR"):
            v.review(self.p, SOURCE, NOW, BODY, receipts)
        with patch.dict(v.TRUSTED_KEYS, dict(validator=vk, reviewer=rk)):
            self.assertEqual(v.review(self.p, SOURCE, NOW, BODY, receipts)["status"], "AWAITING_INDEPENDENT_REVIEW")
            receipts["reviewer"] = reviewer
            result = v.review(self.p, SOURCE, NOW, BODY, receipts)
            self.assertTrue(result["effectiveObjectWriteVerified"])
            self.assertEqual(result["independentAcceptance"], "ACCEPTED")
            self.assertFalse(result["authorizedToExecute"])
            with patch.dict(v.TRUSTED_KEYS, dict(reviewer=vk)), self.assertRaisesRegex(ValueError, "SIGNER_SEPARATION"):
                v.review(self.p, SOURCE, NOW, BODY, receipts)
            with patch.dict(v.TRUST, revoked=[vk["publicKey"]]), self.assertRaisesRegex(ValueError, "INACTIVE_ROOT"):
                v.review(self.p, SOURCE, NOW, BODY, receipts)
            with patch.dict(vk, validUntil=STAMP), self.assertRaisesRegex(ValueError, "INACTIVE_ROOT"):
                v.review(self.p, SOURCE, NOW, BODY, receipts)
            for field, value, reason in (("comment", 2, "SIGNATURE"), ("reviewer", 1, "MISMATCH"),
                                         ("validator", "a"*64, "MISMATCH")):
                with patch.dict(reviewer, {field:value}), self.assertRaisesRegex(ValueError, reason):
                    v.review(self.p, SOURCE, NOW, BODY, receipts)
            with patch.dict(validator, signature="0"*128), self.assertRaisesRegex(ValueError, "SIGNATURE"):
                v.review(self.p, SOURCE, NOW, BODY, receipts)
            self.p["context"] = "e"*64
            with self.assertRaisesRegex(ValueError, "VALIDATOR_MISMATCH"):
                v.review(self.p, SOURCE, NOW, BODY, receipts)

    def test_cli_expiry_and_signed_success(self):
        attestation = dict(packet=self.key, time=STAMP, verdict="AUTHENTICATED_ALL_24_AND_5")
        vk, attestation["signature"] = sign("validator", attestation)
        decision = dict(reviewer=v.REVIEWER, issue=95, comment=42, packet=self.key,
                        validator=v.digest(attestation), verdict="ACCEPT_STORAGE_EVIDENCE", time=STAMP)
        rk, decision["signature"] = sign("reviewer", decision)
        with tempfile.TemporaryDirectory() as tmp, patch.dict(v.TRUSTED_KEYS, validator=vk, reviewer=rk):
            paths = [Path(tmp) / name for name in ("packet", "source", "body", "receipts")]
            paths[0].write_text(json.dumps(self.p))
            paths[1].write_bytes(SOURCE)
            paths[2].write_bytes(BODY)
            paths[3].write_text(json.dumps(dict(validator=attestation, reviewer=decision)))
            argv = ["review", *map(str, paths[:3]), "--receipts", str(paths[3])]
            for delay, expected in [(0, "STORAGE_REVIEW_ONLY"), (900, "EXPIRED_DURING_REVIEW")]:
                candidate = Path(tmp) / f"export-{delay}"
                times = [NOW*10**9, (NOW+delay)*10**9]
                with patch.object(v.sys, "argv", argv + ["--handoff", str(candidate)]), patch.object(v.time, "time_ns", side_effect=times), \
                        patch("sys.stdout", new_callable=io.StringIO) as out:
                    self.assertEqual(v.main(), int(delay > 0))
                    report = json.loads(out.getvalue())
                    self.assertEqual(report["status"], expected)
                    self.assertFalse(report["authorizedToExecute"])
                    self.assertEqual(report["protectedAdmission"], "BLOCKED")
                    self.assertEqual(candidate.exists(), delay == 0)
                    if not delay:
                        self.assertEqual(candidate.stat().st_mode & 0o777, 0o600)
                        exported = json.loads(candidate.read_text())
                        self.assertEqual(exported["body"].encode(), BODY)
                        self.assertEqual(v.digest(exported["binding"]), report["bindingSha256"])

    def test_real_bytes_required(self):
        with self.assertRaisesRegex(ValueError, "ARTIFACT_DIGEST"):
            v.review(self.p, SOURCE, NOW, BODY + b" ")
        for key, value in (("bucket", "other"), ("preparedAt", NOW*1000-1), ("execution", None),
                           ("evidencePrefix", "other"), ("retainUntil", STAMP)):
            body = json.dumps(dict(json.loads(BODY), **{key:value})).encode()
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "ARTIFACT"):
                v.review(fixture(body), SOURCE, NOW, body)

    def test_matrix(self):
        for i in range(24):
            for field in ("decision", "permission", "bucket", "object", "reason"):
                with self.subTest(i=i, field=field), self.assertRaises(ValueError):
                    self.p = fixture()
                    self.p["decisions"][i][field] = "UNKNOWN"
                    v.validate(self.p, NOW)

    def test_incomplete_or_duplicate(self):
        for key in ("media", "decisions"):
            p = fixture()
            p[key][-1]["reference"] = "auth-0"
            with self.assertRaisesRegex(ValueError, "PROVIDER_REFERENCE"):
                v.validate(p, NOW)
            p[key].pop()
            with self.assertRaisesRegex(ValueError, "INCOMPLETE"):
                v.validate(p, NOW)

    def test_runtime(self):
        for field in v.SCOPE:
            p = fixture()
            p["scope"][field] = "wrong"
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, "MISMATCH"):
                v.validate(p, NOW)

    def test_media_sequence(self):
        for index, change in [
            (1, dict(before="8", after="8")),
            (2, dict(before="8", ifGenerationMatch="8")),
            (3, dict(before="4", after="4", ifGenerationMatch="3")),
            (3, dict(ifGenerationMatch="3")),
            (0, dict(time="2026-12-12T20:00:01Z")),
        ]:
            packet = fixture()
            packet["media"][index].update(change)
            with self.subTest(index=index, change=change), self.assertRaisesRegex(ValueError, "MEDIA_SEQUENCE"):
                v.validate(packet, NOW+2)

    def test_media(self):
        for i in range(5):
            for field, value in (("protocol", "resumable"), ("status", 499), ("after", [None, "88", "4", "88", "88"][i]),
                                 ("ifGenerationMatch", "5" if i == 3 else "99")):
                p = fixture()
                p["media"][i][field] = value
                with self.subTest(i=i, field=field), self.assertRaises(ValueError):
                    v.validate(p, NOW)

    def test_staleness(self):
        for now in (NOW-1, NOW+900):
            with self.assertRaisesRegex(ValueError, "STALE"):
                v.validate(self.p, now)
        self.p["decisions"][1]["time"] = "2026-12-12T20:00:01Z"
        with self.assertRaisesRegex(ValueError, "WINDOW"):
            v.validate(self.p, NOW)

    def test_source(self):
        with self.assertRaisesRegex(ValueError, "SOURCE_MISMATCH"):
            v.review(self.p, b"altered", NOW, BODY)

    def test_placeholder_and_drift(self):
        for field in ("evidence", "state", "neighborState"):
            p = fixture()
            p[field] = "0"*64
            with self.assertRaises(ValueError):
                v.validate(p, NOW)

    def test_cli_duplicate_keys(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "export"
            path.write_text('{"secret":1,"secret":2}')
            with patch.object(v.sys, "argv", ["review", str(path), str(path), str(path)]), patch("sys.stdout", new_callable=io.StringIO) as out:
                self.assertEqual(v.main(), 1)
                self.assertFalse(json.loads(out.getvalue())["authorizedToExecute"])
                self.assertNotIn("secret", out.getvalue())


class Readiness(unittest.TestCase):
    def test_collection_plan_is_never_provider_evidence(self):
        from readiness import worksheet
        form = worksheet()
        self.assertFalse(form["authorizedToExecute"])
        self.assertEqual(form["protectedAdmission"], "BLOCKED")
        self.assertEqual(len(form["protected"]), 24)
        self.assertTrue(all(r["providerDecision"] is None for r in form["protected"]))
        self.assertEqual([r["expected"] for r in form["disposable"]], [200,412,200,412,403])
        self.assertTrue(all(r["observed"] is None for r in form["disposable"]))
        with self.assertRaisesRegex(ValueError, "PACKET_FIELDS"):
            v.validate(form, NOW)

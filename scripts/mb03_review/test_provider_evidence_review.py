"""Synthetic fixtures only. No live trust entries."""
import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import provider_evidence_review as v

SOURCE = b"synthetic-only"
STAMP = "2026-12-12T20:00:00Z"
NOW = int(v.evidence_time(STAMP))


def fixture():
    decisions, media = [], []
    for i, row in enumerate(v.matrix("a" * 64)):
        allowed = i < 10
        row["decision"] = row.pop("expected")
        decisions.append(dict(row, reference=f"auth-{i}", time=STAMP,
                              reason="GRANTED" if allowed else "PERMISSION_DENIED"))
    for i, (target, match, status, outcome) in enumerate(v.MEDIA):
        media.append(dict(protocol="objects.insert/media", fixture=target, match=match,
                          ifGenerationMatch=["0", "0", "4", "3", "0"][i],
                          status=status, result=outcome, before=[None, "4", "4", "4", None][i],
                          after=["4", "4", "5", "4", None][i], reference=f"media-{i}", time=STAMP))
    return dict(scope=v.SCOPE.copy(), context="b"*64, policy="c"*64, evidence="a"*64,
                state=v.STATE_GENERATION, neighborState=v.NEIGHBOR_STATE_GENERATION,
                observed=STAMP, expires="2026-12-12T20:15:00Z", decisions=decisions, media=media,
                source=hashlib.sha256(SOURCE).hexdigest())


class Review(unittest.TestCase):
    def setUp(self):
        self.p = fixture()
        self.key = v.digest(self.p)
        self.pins = dict.fromkeys(("policy", "authorization", "generation"), self.p["source"])

    def test_no_self_certification(self):
        self.assertEqual(v.PINS, {})
        result = v.review(self.p, SOURCE, NOW)
        self.assertFalse(result["effectiveObjectWriteVerified"])
        self.assertFalse(result["authorizedToExecute"])
        self.assertEqual(result["status"], "MISSING_TRUSTED_POLICY")
        self.p["pins"] = self.pins
        with self.assertRaisesRegex(ValueError, "PACKET_FIELDS"):
            v.review(self.p, SOURCE, NOW)

    def test_separate_decisions_and_binding(self):
        with patch.dict(v.PINS, {self.key: self.pins}):
            self.pins["authorization"] = "f"*64
            self.assertFalse(v.review(self.p, SOURCE, NOW)["effectiveObjectWriteVerified"])
            self.pins["authorization"] = self.p["source"]
            self.assertEqual(v.review(self.p, SOURCE, NOW)["status"], "AWAITING_INDEPENDENT_REVIEW")
            self.pins["acceptance"] = dict(reviewer=v.REVIEWER, issue=95, comment=1, packet=self.key,
                                           verdict="ACCEPT_STORAGE_EVIDENCE", time=STAMP)
            result = v.review(self.p, SOURCE, NOW)
            self.assertTrue(result["effectiveObjectWriteVerified"])
            self.assertEqual(result["independentAcceptance"], "ACCEPTED")
            self.assertFalse(result["authorizedToExecute"])
            self.pins["acceptance"]["reviewer"] = 1
            with self.assertRaisesRegex(ValueError, "REVIEW_MISMATCH"):
                v.review(self.p, SOURCE, NOW)
            self.p["context"] = "e"*64
            self.assertFalse(v.review(self.p, SOURCE, NOW)["effectiveObjectWriteVerified"])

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

    def test_media(self):
        for i in range(5):
            for field, value in (("protocol", "resumable"), ("status", 499), ("after", [None, "88", "4", "88", "88"][i]),
                                 ("ifGenerationMatch", "4" if i == 3 else "99")):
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
            v.review(self.p, b"altered", NOW)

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
            with patch.object(v.sys, "argv", ["review", str(path), str(path)]), patch("sys.stdout", new_callable=io.StringIO) as out:
                self.assertEqual(v.main(), 1)
                self.assertFalse(json.loads(out.getvalue())["authorizedToExecute"])
                self.assertNotIn("secret", out.getvalue())

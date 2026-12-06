import json
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import inspect_spent_continuation as audit


class SpentClaimTests(unittest.TestCase):
    def test_changed_export_stops_before_storage(self):
        read = Mock()
        with self.assertRaisesRegex(ValueError, "execution differs"):
            audit.verify_claims({}, read)
        read.assert_not_called()

    def test_each_claim_is_pinned_and_checked(self):
        t, p = audit.terminal, audit.previous
        export = {"metadata": {"uid": "fixture"}, "spec": {"template": {"spec": {"containers": [
            {"env": [{"name": "PBOS_SUCCESSOR_OWNER_NONCE", "value": "fixture-nonce"}]}]}}}}
        claims = {
            (t.JOURNAL, t.JOURNAL_GEN): {"sourceSha": t.SOURCE, "bindingDigest": t.BINDING},
            (p.PREDECESSOR, p.GENERATION): {"parentGeneration": t.JOURNAL_GEN, "nonce": p.NONCE,
                                           "decisionSha256": p.PREVIOUS_DECISION},
            (t.JOURNAL + ".successor-2", audit.SPENT_GENERATION): {"originalGeneration": t.JOURNAL_GEN,
                "parentGeneration": p.GENERATION, "nonce": "fixture-nonce", "decisionSha256": audit.successor.DECISION},
        }
        with patch.object(audit.successor, "REHEARSAL_EXECUTION_SHA", audit.successor.checksum(export)):
            result = audit.verify_claims(export, lambda uri, gen: json.dumps(claims[uri, gen]))
            self.assertIs(result["missionExecutionAuthorized"], False)
            for key, record in claims.items():
                for field in record:
                    with self.subTest(key=key, field=field), self.assertRaisesRegex(ValueError, "reservation mismatch"):
                        changed = {**claims, key: {**record, field: "changed"}}
                        audit.verify_claims(export, lambda uri, gen: json.dumps(changed[uri, gen]))

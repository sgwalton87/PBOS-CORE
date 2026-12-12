"""Focused synthetic evidence tests for the offline Gen50 reconciler."""
import copy
import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import session_proof_receipt_reconciler as verifier
from resumable_create_permission_proof import EXACT_CREATE_PATHS


def bundle():
    reads = []
    for index in (0, 2, 4, 5, 6, 8, 11, 14, 15, 16, 19, 21):
        observed = "CAN_ACCESS" if index < 10 else "CANNOT_ACCESS"
        reads.append(dict(caseIndex=index, expected=observed, observed=observed, matches=True))
    creates = []
    before = []
    for index, (bucket, name) in EXACT_CREATE_PATHS.items():
        row = dict(caseIndex=index, observed="DENIED_403", matches=True, sessionStarted=False)
        if index in (1, 3, 7, 9):
            row.update(observed="SESSION_200_CANCELLED_499", sessionStarted=True, sessionCancelled=True)
        creates.append(row)
        generation = {1: "1796885104160993", 18: "1796753211994893"}.get(index)
        metadata = (dict(generation=generation, eventBasedHold=False, temporaryHold=False)
                    if generation else None)
        before.append(dict(caseIndex=index, bucket=bucket, name=name, metadata=metadata))
    receipt = dict(
        status="MB03_SESSION_CREATE_PROBE_REVIEW_RECEIPT",
        runtimePrincipal="pbos-mb03-playbook-codex@pbos-genesis-staging.iam.gserviceaccount.com",
        attempt="1de355a4-a25a-44bd-8086-ba546b5613b0",
        scope="PROVIDER_GET_READS_AND_CREATE_SESSION_INITIATION_CANCEL_ONLY",
        providerReadChecksPassed=12, createChecksPassed=12, positiveCreate=4, negativeCreate=8,
        readChecks=reads, createChecks=creates, dataUploadPerformed=False,
        effectiveObjectWriteVerified=False, independentReceiptAcceptanceRequired=True,
        externalObjectMetadataReconciliationRequired=True, rehearsalExecutionAuthorized=False,
        missionExecutionAuthorized=False, mb03Certified=False,
    )
    return dict(schemaVersion=1, receipt=receipt, before=before, after=copy.deepcopy(before))


def invoke(raw):
    output = io.StringIO()
    with patch.object(sys, "argv", ["verifier"]), patch.object(
        sys, "stdin", io.TextIOWrapper(io.BytesIO(raw))
    ), patch.object(sys, "stdout", output):
        code = verifier.main()
    return code, json.loads(output.getvalue())


class ReconcilerTest(unittest.TestCase):
    def test_complete_bundle_is_review_only(self):
        evidence = bundle()
        evidence["after"].reverse()
        code, output = invoke(json.dumps(evidence).encode())
        self.assertEqual(code, 0)
        self.assertEqual(output.pop("status"), "MB03_SESSION_RECEIPT_OFFLINE_RECONCILED_REVIEW_ONLY")
        output.pop("providerEnforcementTiming")
        output.pop("expectedCreateSessionOutcomeMatches")
        self.assertEqual(set(output), {
            "effectiveObjectWriteVerified", "independentLiveMethodAcceptanceVerified",
            "gateAVerified", "rehearsalExecutionAuthorized", "missionExecutionAuthorized",
            "mb03Certified",
        })
        self.assertTrue(all(value is False for value in output.values()))

    def test_legacy_create_counters_report_only_expected_session_outcome_matches(self):
        evidence = bundle()
        for inconclusive in (False, True):
            with self.subTest(inconclusive=inconclusive):
                if inconclusive:
                    evidence["receipt"]["createChecks"][0]["observed"] = "UNAVAILABLE"
                code, output = invoke(json.dumps(evidence).encode())
                self.assertEqual(output["providerEnforcementTiming"], "UNPROVED")
                if inconclusive:
                    self.assertEqual(code, 1)
                    self.assertNotIn("expectedCreateSessionOutcomeMatches", output)
                else:
                    self.assertEqual(code, 0)
                    self.assertEqual(output["expectedCreateSessionOutcomeMatches"], {
                        "total": 12,
                        "sessionStartedAndCancelled": 4,
                        "sessionInitiationDenied": 8,
                    })
                for legacy_key in ("createChecksPassed", "positiveCreate", "negativeCreate"):
                    self.assertNotIn(legacy_key, output)

    def test_review_plan_and_mismatched_headers_block(self):
        for key, bad in (
            ("status", "MB03_REVIEW_ONLY_NO_PROVIDER_CALLS"),
            ("runtimePrincipal", "different"), ("attempt", "different"),
            ("createChecksPassed", 11), ("positiveCreate", 4.0),
            ("effectiveObjectWriteVerified", True),
            ("effectiveObjectWriteVerified", 0), ("rehearsalExecutionAuthorized", True),
        ):
            with self.subTest(key=key, bad=bad):
                evidence = bundle()
                evidence["receipt"][key] = bad
                with self.assertRaises(verifier.Blocked):
                    verifier.reconcile(evidence)

    def test_missing_extra_duplicate_or_inconclusive_permission_cases_block(self):
        for key in ("readChecks", "createChecks"):
            for change in ("missing", "extra", "duplicate", "inconclusive", "wrong_type"):
                with self.subTest(key=key, change=change):
                    evidence = bundle()
                    rows = evidence["receipt"][key]
                    if change == "missing":
                        rows.pop()
                    elif change == "extra":
                        rows.append(rows[0])
                    elif change == "duplicate":
                        rows[-1] = rows[0]
                    elif change == "wrong_type":
                        rows[0]["matches"] = 1
                    else:
                        rows[0]["observed"] = "UNAVAILABLE"
                    with self.assertRaises(verifier.Blocked):
                        verifier.reconcile(evidence)

    def test_cancellation_and_denial_evidence_block_on_mismatch(self):
        for position, changes in (
            (0, {"sessionCancelled": False}),
            (4, {"sessionStarted": True}),
            (4, {"observed": "SESSION_200_CANCELLED_499"}),
        ):
            with self.subTest(changes=changes):
                evidence = bundle()
                evidence["receipt"]["createChecks"][position].update(changes)
                with self.assertRaises(verifier.Blocked):
                    verifier.reconcile(evidence)

    def test_every_metadata_target_is_required_and_identity_matched(self):
        for side in ("before", "after"):
            for position in range(12):
                with self.subTest(side=side, position=position):
                    evidence = bundle()
                    evidence[side][position]["name"] += "-wrong"
                    with self.assertRaises(verifier.Blocked):
                        verifier.reconcile(evidence)
            for change in ("missing", "extra", "duplicate"):
                with self.subTest(side=side, change=change):
                    evidence = bundle()
                    rows = evidence[side]
                    if change == "missing":
                        rows.pop()
                    elif change == "extra":
                        rows.append(rows[0])
                    else:
                        rows[-1] = rows[0]
                    with self.assertRaises(verifier.Blocked):
                        verifier.reconcile(evidence)

    def test_generation_presence_and_holds_block_on_drift(self):
        for side in ("before", "after"):
            for position, changes in (
                (0, None),
                (0, {"generation": "1796885104160994"}),
                (0, {"eventBasedHold": True}),
                (0, {"temporaryHold": 0}),
                (1, {"generation": "1"}),
                (4, {"generation": "1"}),  # package was expected absent
                (8, {"generation": "1796753211994894"}),
                (8, {"temporaryHold": True}),
            ):
                with self.subTest(side=side, position=position, changes=changes):
                    evidence = bundle()
                    row = evidence[side][position]
                    if changes is None:
                        row["metadata"] = None
                    else:
                        row["metadata"] = {**(row["metadata"] or {}), **changes}
                    with self.assertRaises(verifier.Blocked):
                        verifier.reconcile(evidence)

    def test_neighbor_hold_may_be_present_if_unchanged(self):
        evidence = bundle()
        for side in ("before", "after"):
            neighbor = next(row for row in evidence[side] if row["caseIndex"] == 18)
            neighbor["metadata"]["eventBasedHold"] = True
        verifier.reconcile(evidence)

    def test_cli_blocks_malformed_oversize_duplicate_and_unexpected_input_without_echo(self):
        evidence = bundle()
        evidence["receipt"]["unexpected"] = "SYNTHETIC_MARKER"
        for raw in (b'{"schemaVersion":1,"schemaVersion":1}', b'{SYNTHETIC_MARKER',
                    b" " * (verifier.MAX_BYTES + 1), json.dumps(evidence).encode()):
            with self.subTest(size=len(raw)):
                code, output = invoke(raw)
                self.assertEqual(code, 1)
                self.assertEqual(output["status"], "MB03_SESSION_RECEIPT_OFFLINE_BLOCKED")
                self.assertNotIn("SYNTHETIC_MARKER", json.dumps(output))


if __name__ == "__main__":
    unittest.main()

"""Regression check that the release matrix preserves the canonical access-plan indices."""
from pathlib import Path
import unittest

from provider_evidence_review import ATTEMPT, NEIGHBOR, plan


class A1StorageMatrixTest(unittest.TestCase):
    def test_coverage(self):
        source = Path(__file__).parent / "a1" / "storage-matrix.md"
        rows = [line.strip("|").strip().split(" | ") for line in source.read_text().splitlines()
                if line.startswith("| ") and line[2].isdigit()]
        cases = plan()
        self.assertEqual(len(cases), 24)
        self.assertEqual(len(rows), len(cases))
        for index, (row, case) in enumerate(zip(rows, cases)):
            with self.subTest(index=index):
                self.assertEqual(row[0], str(index))
                bucket = {"pbos-genesis-staging-mb03-rehearsal": "D",
                          "pbos-genesis-staging-mb03-rehearsal-journal": "J"}[case["bucket"]]
                path = case["object"]
                if path:
                    path = path.replace(ATTEMPT, "A").replace(NEIGHBOR, "N").replace("0" * 64, "H")
                self.assertEqual(row[2], "`" + bucket + ("/" + path if path else "") + "`")
                self.assertEqual(row[3], "`" + case["permission"] + "`")
                self.assertEqual(row[5], "Allow" if case["expected"] == "CAN_ACCESS" else "Deny")
                self.assertEqual(row[6], "UNOBSERVED")

import errno
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import rehearsal_receipt_storage as storage


class ReceiptStorageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.target = self.directory / "deadline.json"

    def test_atomic_create_and_duplicate(self):
        storage.publish(self.target, {"version": 14})
        with self.assertRaises(FileExistsError):
            storage.publish(self.target, {"version": 15})
        self.assertEqual(json.loads(self.target.read_text()), {"version": 14})

    def test_sync_failure_exposes_no_partial_receipt(self):
        with patch.object(storage.os, "fsync", side_effect=OSError(errno.ENOSPC, "full")):
            with self.assertRaises(OSError):
                storage.publish(self.target, {"version": 14})
        self.assertEqual(list(self.directory.iterdir()), [])

    def test_reserve_failure_at_preflight(self):
        reserve = storage.RetirementReserve(self.directory)
        with patch.object(storage.os, "fsync", side_effect=OSError(errno.ENOSPC, "full")):
            with self.assertRaises(OSError):
                reserve.acquire()
        self.assertFalse(reserve.acquired)
        self.assertFalse(reserve.path.exists())

    def test_second_helper_cannot_release_first_reserve(self):
        first = storage.RetirementReserve(self.directory)
        second = storage.RetirementReserve(self.directory)
        first.acquire()
        with self.assertRaises(FileExistsError):
            second.acquire()
        second.release()
        self.assertTrue(first.path.exists())
        first.release()
        self.assertFalse(first.path.exists())

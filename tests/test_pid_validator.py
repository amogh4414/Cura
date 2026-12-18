"""Unit tests for Developer 2's PID validation and normalization module."""

import unittest

from pid_validator import extract_and_validate_pids, normalize_pid, validate_pid


class TestPidValidator(unittest.TestCase):
    def test_normalize_messy_pid_formats(self):
        self.assertEqual(normalize_pid("pid 1001"), "PID-1001")
        self.assertEqual(normalize_pid("PID_1002"), "PID-1002")
        self.assertEqual(normalize_pid("pid#001003"), "PID-1003")
        self.assertIsNone(normalize_pid("PID-0000"))
        self.assertIsNone(normalize_pid("PID-ABC"))

    def test_validate_pid_rejects_invalid_tokens(self):
        self.assertFalse(validate_pid("")["is_valid"])
        self.assertFalse(validate_pid("PID-0")["is_valid"])
        self.assertFalse(validate_pid("PID-XYZ")["is_valid"])
        self.assertFalse(validate_pid("ORD-1001")["is_valid"])

        ok = validate_pid("pid-1004")
        self.assertTrue(ok["is_valid"])
        self.assertEqual(ok["normalized_pid"], "PID-1004")

    def test_extract_multiple_and_invalid_pids(self):
        res = extract_and_validate_pids(
            "Help with pid 1001 and PID_1002",
            "My receipt also mentions PID-1001 and PID-0000.",
        )
        self.assertEqual(res["primary_pid"], "PID-1001")
        self.assertEqual(res["valid_pids"], ["PID-1001", "PID-1002"])
        self.assertEqual(res["invalid_tokens"], ["PID-0000"])
        self.assertTrue(res["has_multiple_pids"])
        self.assertTrue(res["needs_manual_pid_check"])


if __name__ == "__main__":
    unittest.main()

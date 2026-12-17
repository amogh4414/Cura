"""Unit tests for Developer 3's complaint priority triage module."""

import unittest

from complaint_priority import assess_complaint_priority, prioritize_batch


class TestComplaintPriority(unittest.TestCase):
    def test_safety_hazard_is_high_priority(self):
        res = assess_complaint_priority(
            "Charger sparks",
            "The adapter smells burnt when plugged in.",
            category="Product",
            confidence=0.92,
        )
        self.assertEqual(res["priority"], "High")
        self.assertEqual(res["sla_hours"], 4)
        self.assertTrue(res["escalation_recommended"])

    def test_low_confidence_flags_human_triage(self):
        res = assess_complaint_priority(
            "Order issue",
            "Still waiting for an update on Tuesday.",
            category="Product",
            confidence=0.55,
        )
        self.assertEqual(res["priority"], "Medium")
        self.assertEqual(res["sla_hours"], 24)
        self.assertTrue(res["human_triage_required"])

    def test_routine_inquiry_is_low_priority(self):
        res = assess_complaint_priority(
            "Question about delivery",
            "Please share the invoice copy.",
            category="Service",
            confidence=0.88,
        )
        self.assertEqual(res["priority"], "Low")
        self.assertEqual(res["sla_hours"], 48)
        self.assertFalse(res["escalation_recommended"])

    def test_prioritize_batch_sorts_highest_first(self):
        items = [
            {"subject": "Invoice question", "body": "Please resend receipt.", "confidence": 0.85},
            {"subject": "Overheating laptop", "body": "Device sparks and smells burnt.", "confidence": 0.90},
        ]
        ranked = prioritize_batch(items)
        self.assertEqual(ranked[0]["priority"], "High")
        self.assertEqual(ranked[1]["priority"], "Low")


if __name__ == "__main__":
    unittest.main()

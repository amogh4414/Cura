"""Unit tests for Developer 1's complaint text analysis module."""

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from text_analysis import analyze_complaint_text, summarize_dataset_texts

class TestTextAnalysis(unittest.TestCase):
    def test_empty_complaint_returns_zero_metrics(self):
        res = analyze_complaint_text("   ", "")
        self.assertEqual(res["word_count"], 0)
        self.assertEqual(res["tone"], "neutral")
        self.assertFalse(res["contains_urgency_cue"])

    def test_frustrated_urgent_complaint(self):
        res = analyze_complaint_text(
            "URGENT missed visit!!",
            "Nobody came and this is broken for days.",
        )
        self.assertTrue(res["contains_urgency_cue"])
        self.assertIn("urgent", res["urgency_keywords_found"])
        self.assertEqual(res["tone"], "frustrated")
        self.assertGreater(res["word_count"], 5)

    def test_polite_question_complaint(self):
        res = analyze_complaint_text(
            "Return question",
            "Hello, please tell me how to exchange PID-1001?",
        )
        self.assertEqual(res["tone"], "polite")
        self.assertTrue(res["has_question"])
        self.assertNotIn("pid", res["cleaned_preview"])

    def test_summarize_dataset_texts(self):
        with TemporaryDirectory() as directory:
            csv_path = Path(directory) / "complaints.csv"
            csv_path.write_text(
                "complaint_text,category\n"
                "Broken display,Product\n"
                "Please reschedule,Service\n"
                ",Service\n",
                encoding="utf-8",
            )
            summary = summarize_dataset_texts(str(csv_path))

        self.assertEqual(summary["total_rows"], 2)
        self.assertEqual(
            {category: stats["count"] for category, stats in summary["by_category"].items()},
            {"Product": 1, "Service": 1},
        )


if __name__ == "__main__":
    unittest.main()

"""Unit tests for Developer 1's complaint text analysis module."""

from pathlib import Path
import unittest

from text_analysis import analyze_complaint_text, summarize_dataset_texts

ROOT = Path(__file__).resolve().parent.parent
CSV_PATH = ROOT / "complaints.csv" if (ROOT / "complaints.csv").is_file() else Path("complaints.csv")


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
        summary = summarize_dataset_texts(str(CSV_PATH))
        self.assertEqual(summary["total_rows"], 400)
        self.assertIn("Service", summary["by_category"])
        self.assertIn("Product", summary["by_category"])


if __name__ == "__main__":
    unittest.main()

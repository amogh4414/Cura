"""Automated unit and integration checks for Cura's ML pipeline and FastAPI app."""

import os
from pathlib import Path
import types
import unittest

from fastapi import HTTPException
from pydantic import ValidationError

import app as api_module
import train as train_module

ROOT = Path(__file__).resolve().parent.parent


class TestProjectIntegrity(unittest.TestCase):
    def test_essential_files_exist(self):
        required_files = [
            "train.py",
            "app.py",
            "complaints.csv",
            "cura_model.joblib",
            "requirements.txt",
            "README.md",
            "MLOPS_ARCHITECTURE.md",
            "STARTUP_GUIDE.md",
            "script/Code.gs",
            "script/Gemini.gs",
            "script/Dashboard.html",
        ]
        for rel_path in required_files:
            with self.subTest(file=rel_path):
                self.assertTrue((ROOT / rel_path).is_file(), f"Missing required file: {rel_path}")


class TestHybridClassifier(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bundle = api_module.load_model_bundle()

    def test_clean_text_strips_pid_leakage(self):
        cleaned = train_module.clean_text("My PID-1001 headphones stopped charging!")
        self.assertNotIn("pid", cleaned)
        self.assertNotIn("1001", cleaned)
        self.assertIn("headphones", cleaned)

    def test_pid_detection_routes_to_product(self):
        res = train_module.classify_complaint(
            "Issue with pid-1001",
            "Scroll wheel is stuck.",
            self.bundle,
        )
        self.assertEqual(res["category"], "Product")
        self.assertEqual(res["classification_method"], "PID_DETECTED")
        self.assertEqual(res["pid"], "PID-1001")
        self.assertFalse(res["needs_manual_review"])

    def test_ml_service_prediction(self):
        res = train_module.classify_complaint(
            "Technician missed appointment",
            "We waited three hours for the scheduled visit and nobody arrived.",
            self.bundle,
        )
        self.assertEqual(res["category"], "Service")
        self.assertEqual(res["classification_method"], "ML_MODEL")
        self.assertIsNone(res["pid"])

    def test_low_confidence_triggers_manual_review(self):
        res = train_module.classify_complaint(
            "Order issue",
            "I need help with my order from last Tuesday, still not sorted out.",
            self.bundle,
        )
        self.assertEqual(res["classification_method"], "ML_MODEL")
        self.assertLess(res["confidence"], self.bundle["confidence_threshold"])
        self.assertTrue(res["needs_manual_review"])


class TestFastAPIService(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bundle = api_module.load_model_bundle()
        api_module.app.state.model_bundle = cls.bundle
        cls.request = types.SimpleNamespace(app=api_module.app)

    def tearDown(self):
        os.environ.pop("ML_API_SECRET", None)

    def test_health_endpoint(self):
        health = api_module.health_check(self.request)
        self.assertEqual(health.status, "ok")
        self.assertTrue(health.model_loaded)
        self.assertEqual(health.model_version, "1.0.0")

    def test_secret_auth_validation(self):
        # Missing server secret -> 503
        with self.assertRaises(HTTPException) as ctx_503:
            api_module.verify_api_secret("anything")
        self.assertEqual(ctx_503.exception.status_code, 503)

        os.environ["ML_API_SECRET"] = "ci-test-secret"
        # Missing or wrong client header -> 401
        with self.assertRaises(HTTPException) as ctx_401:
            api_module.verify_api_secret("wrong-secret")
        self.assertEqual(ctx_401.exception.status_code, 401)

        # Valid secret -> passes
        api_module.verify_api_secret("ci-test-secret")

    def test_empty_payload_rejected(self):
        with self.assertRaises(ValidationError):
            api_module.ComplaintRequest(subject="   ", body="")

    def test_predict_endpoint_response_contract(self):
        payload = api_module.ComplaintRequest(
            subject="Broken screen PID-1002",
            body="Arrived damaged.",
        )
        res = api_module.predict_complaint(payload, self.request)
        self.assertEqual(res.category, "Product")
        self.assertEqual(res.classification_method, "PID_DETECTED")
        self.assertEqual(res.pid, "PID-1002")
        self.assertIn("Rule-based", res.classification_note)


if __name__ == "__main__":
    unittest.main()

"""
Cura - FastAPI Inference Service
--------------------------------
Loads cura_model.joblib once at startup and exposes:
  - GET  /health   : Unauthenticated health check
  - POST /predict  : X-Cura-Secret protected hybrid complaint classifier done by chinmay a s
"""

from contextlib import asynccontextmanager
import logging
import os
from pathlib import Path
import secrets
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse
import joblib
from pydantic import BaseModel, Field, model_validator

from train import classify_complaint

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("cura.api")
MODEL_FILE = Path(__file__).resolve().parent / "cura_model.joblib"


def load_model_bundle(model_path: Path = MODEL_FILE) -> dict:
    """Load and validate the saved joblib bundle once on startup."""
    if not model_path.exists():
        raise RuntimeError("Model artifact 'cura_model.joblib' not found. Run 'python train.py' first.")
    try:
        bundle = joblib.load(model_path)
    except Exception as exc:
        raise RuntimeError("Model artifact 'cura_model.joblib' could not be loaded.") from exc

    required = {"pipeline", "model_version", "confidence_threshold"}
    if not isinstance(bundle, dict) or not required.issubset(bundle.keys()):
        raise RuntimeError("Model artifact 'cura_model.joblib' is missing required keys.")
    return bundle


@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    FastAPI startup/shutdown lifecycle hook.
    Loads cura_model.joblib into memory ONCE when Uvicorn boots so every
    /predict request runs in milliseconds without reloading or retraining.
    """
    app.state.model_bundle = load_model_bundle()
    logger.info("Cura model loaded (version=%s).", app.state.model_bundle["model_version"])
    yield
    app.state.model_bundle = None


app = FastAPI(title="Cura Complaint Classification API", version="1.0.0", lifespan=lifespan)


@app.exception_handler(Exception)
async def safe_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Catch unexpected server errors without leaking stack traces or file paths."""
    logger.exception("Unhandled error on %s", request.url.path)
    return JSONResponse(status_code=500, content={"detail": "Internal server error."})


class ComplaintRequest(BaseModel):
    """Validated input schema sent by Google Apps Script or Swagger UIhiiii."""

    subject: str = Field(default="", max_length=500)
    body: str = Field(default="", max_length=10000)

    @model_validator(mode="after")
    def require_non_empty(self) -> "ComplaintRequest":
        """Reject empty requests before touching the ML model."""
        if not self.subject.strip() and not self.body.strip():
            raise ValueError("At least one of 'subject' or 'body' must be non-empty.")
        return self


class HealthResponse(BaseModel):
    status: Literal["ok"]
    model_loaded: bool
    model_version: str
    confidence_threshold: float


class PredictResponse(BaseModel):
    category: Literal["Service", "Product"]
    confidence: float
    classification_method: Literal["PID_DETECTED", "ML_MODEL"]
    pid: str | None = None
    needs_manual_review: bool
    model_version: str
    classification_note: str


def verify_api_secret(x_cura_secret: str | None = Header(default=None, alias="X-Cura-Secret")) -> None:
    """
    Verify X-Cura-Secret against ML_API_SECRET env var.
    Uses secrets.compare_digest() for constant-time comparison (prevents timing attacks)
    and fails closed (HTTP 503) if ML_API_SECRET is not configured on the server.
    """
    expected = os.getenv("ML_API_SECRET", "")
    if not expected:
        raise HTTPException(status_code=503, detail="API authentication is not configured on the server.")
    if not x_cura_secret or not secrets.compare_digest(x_cura_secret.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(status_code=401, detail="Unauthorized: invalid or missing X-Cura-Secret header.")


@app.get("/health", response_model=HealthResponse, tags=["System"])
def health_check(request: Request) -> HealthResponse:
    """Unauthenticated liveness endpoint for quick uptime & model version checks."""
    bundle = getattr(request.app.state, "model_bundle", None)
    if bundle is None:
        raise HTTPException(status_code=503, detail="Model is not loaded.")
    return HealthResponse(
        status="ok",
        model_loaded=True,
        model_version=bundle["model_version"],
        confidence_threshold=bundle["confidence_threshold"],
    )


@app.post("/predict", response_model=PredictResponse, dependencies=[Depends(verify_api_secret)], tags=["Classification"])
def predict_complaint(payload: ComplaintRequest, request: Request) -> PredictResponse:
    """
    Protected classification endpoint called by Google Apps Script.
    Reuses train.classify_complaint() directly so serving matches training behavior.
    """
    bundle = getattr(request.app.state, "model_bundle", None)
    if bundle is None:
        raise HTTPException(status_code=503, detail="Model is not loaded.")

    result = classify_complaint(payload.subject, payload.body, bundle)
    # Clarify whether confidence=1.0 came from the PID rule or from Logistic Regression
    note = (
        "Rule-based PID detection (not an ML probability). Verify ownership in Sheets."
        if result["classification_method"] == "PID_DETECTED"
        else "TF-IDF + Logistic Regression predicted probability."
    )
    return PredictResponse(**result, classification_note=note)

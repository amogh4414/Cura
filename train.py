"""
Cura - Model Training & Hybrid Classification
---------------------------------------------
Loads labelled complaints from complaints.csv (columns: complaint_text, category),
trains a TF-IDF + Logistic Regression classifier (Service vs Product),
evaluates it on a stratified 80/20 split, and saves cura_model.joblib.

Note: complaints.csv contains synthetic prototype data for academic demo use;
evaluation metrics do not establish real-world production accuracy.
"""

from datetime import datetime, timezone
import re

import joblib
import pandas as pd
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    accuracy_score,
    classification_report,
    confusion_matrix,
    f1_score,
    precision_score,
    recall_score,
)
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline

# Fixed seed ensures the 80/20 split and LogisticRegression weights are 100% reproducible
RANDOM_SEED = 42
MODEL_VERSION = "1.0.0"
# Predictions with ML probability below 0.60 are flagged for human Manual Review
CONFIDENCE_THRESHOLD = 0.60
CATEGORIES = ["Service", "Product"]

DATASET_PATH = "complaints.csv"
MODEL_PATH = "cura_model.joblib"
# Matches product identifiers like PID-1001 or pid-42 anywhere in subject or body
PID_PATTERN = re.compile(r"\b(PID-\d+)\b", re.IGNORECASE)


def extract_pid(subject: str, body: str) -> str | None:
    """Return uppercase PID-<digits> if found in subject or body, else None."""
    match = PID_PATTERN.search(f"{subject or ''} {body or ''}")
    return match.group(1).upper() if match else None


def clean_text(text: str) -> str:
    """
    Normalize complaint text before TF-IDF vectorization:
      1. Strip PID-<digits> so the ML model never memorizes product IDs (prevents data leakage).
      2. Lowercase text and strip URLs/punctuation so word counts stay consistent.
    """
    if not text:
        return ""
    text = PID_PATTERN.sub(" ", text).lower()
    text = re.sub(r"https?://\S+|www\.\S+", " ", text)
    text = re.sub(r"[^a-z0-9\s]", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def load_dataset(csv_path: str = DATASET_PATH) -> pd.DataFrame:
    """Load and validate the two-column complaint dataset."""
    df = pd.read_csv(csv_path).dropna(subset=["complaint_text", "category"])
    df = df[df["category"].isin(CATEGORIES)].reset_index(drop=True)
    if df.empty:
        raise ValueError(f"No valid training rows found in '{csv_path}'.")
    return df


def train_model(df: pd.DataFrame) -> dict:
    """
    Train TF-IDF + Logistic Regression and return a serializable model bundle.
    Bundling vectorizer + classifier in one sklearn Pipeline guarantees training
    and inference apply the exact same vocabulary and feature weights.
    """
    X = df["complaint_text"].astype(str).apply(clean_text)
    y = df["category"]

    # Stratified split keeps the exact 50/50 Service vs Product ratio in train & test
    X_train, X_test, y_train, y_test = train_test_split(
        X, y, test_size=0.20, stratify=y, random_state=RANDOM_SEED
    )

    pipeline = Pipeline([
        # Unigrams + bigrams capture phrases like "missed appointment" or "wrong item"
        ("tfidf", TfidfVectorizer(ngram_range=(1, 2), min_df=2, max_df=0.95, sublinear_tf=True)),
        # class_weight="balanced" guards against class imbalance; C=1.0 applies standard L2 regularization
        ("clf", LogisticRegression(C=1.0, max_iter=1000, class_weight="balanced", random_state=RANDOM_SEED)),
    ])
    pipeline.fit(X_train, y_train)
    y_pred = pipeline.predict(X_test)

    acc = accuracy_score(y_test, y_pred)
    prec = precision_score(y_test, y_pred, average="macro")
    rec = recall_score(y_test, y_pred, average="macro")
    macro_f1 = f1_score(y_test, y_pred, average="macro")
    cm = confusion_matrix(y_test, y_pred, labels=CATEGORIES)

    print(f"Dataset: {len(df)} rows ({len(X_train)} train / {len(X_test)} test) | Counts: {y.value_counts().to_dict()}")
    print(f"Accuracy: {acc:.4f} | Precision: {prec:.4f} | Recall: {rec:.4f} | Macro F1: {macro_f1:.4f}")
    print("\nConfusion Matrix (rows=Actual, cols=Predicted):")
    print(pd.DataFrame(cm, index=[f"Actual {c}" for c in CATEGORIES], columns=[f"Pred {c}" for c in CATEGORIES]))
    print("\nClassification Report:")
    print(classification_report(y_test, y_pred, target_names=CATEGORIES, digits=4))

    return {
        "pipeline": pipeline,
        "model_version": MODEL_VERSION,
        "categories": CATEGORIES,
        "confidence_threshold": CONFIDENCE_THRESHOLD,
        "trained_at": datetime.now(timezone.utc).isoformat(),
        "metrics": {
            "accuracy": round(float(acc), 4),
            "precision_macro": round(float(prec), 4),
            "recall_macro": round(float(rec), 4),
            "macro_f1": round(float(macro_f1), 4),
            "test_size": int(len(X_test)),
        },
        "note": "Trained on synthetic data for prototype demonstration only.",
    }


def classify_complaint(subject: str, body: str, model_bundle: dict) -> dict:
    """
    Hybrid classifier:
      1. If a PID-<digits> exists -> Product (PID_DETECTED, confidence=1.0).
      2. Else -> ML model prediction; flag needs_manual_review if confidence < 0.60.
    """
    # Step 1: Deterministic PID rule (ownership is verified later in Google Sheets)
    detected_pid = extract_pid(subject, body)
    if detected_pid:
        return {
            "category": "Product",
            "confidence": 1.0,
            "classification_method": "PID_DETECTED",
            "pid": detected_pid,
            "needs_manual_review": False,
            "model_version": model_bundle["model_version"],
        }

    # Step 2: ML fallback when no PID is found -> run trained Pipeline on cleaned texthiiii
    cleaned = clean_text(f"{subject or ''} {body or ''}")
    pipeline = model_bundle["pipeline"]
    probs = pipeline.predict_proba([cleaned])[0]
    best_idx = int(probs.argmax())
    confidence = float(probs[best_idx])

    return {
        "category": str(pipeline.classes_[best_idx]),
        "confidence": round(confidence, 4),
        "classification_method": "ML_MODEL",
        "pid": None,
        # Low-confidence predictions (< 0.60) skip Gemini and route to Manual Review
        "needs_manual_review": confidence < model_bundle["confidence_threshold"],
        "model_version": model_bundle["model_version"],
    }


if __name__ == "__main__":
    data = load_dataset(DATASET_PATH)
    bundle = train_model(data)
    joblib.dump(bundle, MODEL_PATH)
    print(f"Saved model bundle -> {MODEL_PATH}")

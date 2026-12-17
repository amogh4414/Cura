"""
Cura - Complaint Text Analysis Module (Developer 1: feature/text-analysis)
--------------------------------------------------------------------------
Extracts lightweight, explainable linguistic and urgency features from
customer complaint subjects and bodies without modifying the core ML pipeline.
"""

import re
import pandas as pd

from train import clean_text

URGENCY_KEYWORDS = {
    "urgent",
    "asap",
    "immediately",
    "emergency",
    "unacceptable",
    "broken",
    "dead",
    "never",
    "missed",
    "days",
    "weeks",
    "twice",
    "outrageous",
    "still",
}

POLITE_KEYWORDS = {
    "please",
    "thank",
    "thanks",
    "kindly",
    "appreciate",
    "hello",
    "regards",
}


def analyze_complaint_text(subject: str, body: str) -> dict:
    """
    Analyze a single complaint email's subject and body.

    Returns counts, urgency indicators, lexical tone, question presence,
    and a cleaned preview matching Cura's preprocessing rules.
    """
    subj = (subject or "").strip()
    content = (body or "").strip()
    combined = f"{subj} {content}".strip()

    if not combined:
        return {
            "word_count": 0,
            "char_count": 0,
            "sentence_count": 0,
            "avg_word_length": 0.0,
            "contains_urgency_cue": False,
            "urgency_keywords_found": [],
            "tone": "neutral",
            "has_question": False,
            "cleaned_preview": "",
        }

    words = re.findall(r"[A-Za-z0-9']+", combined)
    word_count = len(words)
    char_count = len(combined)
    sentences = [s for s in re.split(r"[.!?]+", combined) if s.strip()]
    sentence_count = max(len(sentences), 1)
    avg_word_length = round(sum(len(w) for w in words) / word_count, 2) if word_count else 0.0

    lower_tokens = {w.lower() for w in words}
    urgency_found = sorted(lower_tokens & URGENCY_KEYWORDS)
    polite_found = sorted(lower_tokens & POLITE_KEYWORDS)

    all_caps_words = [w for w in words if len(w) >= 3 and w.isupper() and not w.startswith("PID")]
    has_heavy_punctuation = ("!!" in combined) or ("??" in combined)

    if len(urgency_found) >= 2 or len(all_caps_words) >= 2 or has_heavy_punctuation:
        tone = "frustrated"
    elif polite_found and not urgency_found:
        tone = "polite"
    else:
        tone = "neutral"

    cleaned = clean_text(combined)
    return {
        "word_count": word_count,
        "char_count": char_count,
        "sentence_count": sentence_count,
        "avg_word_length": avg_word_length,
        "contains_urgency_cue": len(urgency_found) > 0,
        "urgency_keywords_found": urgency_found,
        "tone": tone,
        "has_question": "?" in combined,
        "cleaned_preview": cleaned[:120],
    }


def summarize_dataset_texts(csv_path: str = "complaints.csv") -> dict:
    """Compute text statistics across the labelled complaints.csv dataset."""
    df = pd.read_csv(csv_path).dropna(subset=["complaint_text", "category"])
    analyses = [analyze_complaint_text("", str(text)) for text in df["complaint_text"]]

    df = df.copy()
    df["word_count"] = [a["word_count"] for a in analyses]
    df["has_urgency"] = [a["contains_urgency_cue"] for a in analyses]

    by_category = {}
    for cat, group in df.groupby("category"):
        by_category[str(cat)] = {
            "count": int(len(group)),
            "avg_word_count": round(float(group["word_count"].mean()), 2),
            "urgency_rate": round(float(group["has_urgency"].mean()), 4),
        }

    return {
        "total_rows": int(len(df)),
        "overall_avg_word_count": round(float(df["word_count"].mean()), 2),
        "by_category": by_category,
    }


if __name__ == "__main__":
    sample_1 = analyze_complaint_text(
        "URGENT: Technician missed appointment!!",
        "I waited all morning and nobody came. This happened twice already.",
    )
    sample_2 = analyze_complaint_text(
        "Return inquiry",
        "Hello, could you please share return instructions for my keyboard?",
    )
    print("Sample 1 (Frustrated/Urgent):", sample_1)
    print("Sample 2 (Polite Question)  :", sample_2)
    print("Dataset Summary             :", summarize_dataset_texts("complaints.csv"))

"""
Cura - Complaint Priority & SLA Triage Module (Developer 3: feature/complaint-priority)
--------------------------------------------------------------------------------------
Assigns an explainable priority level (High, Medium, Low) and target SLA
response window using complaint severity cues, category, and ML confidence.
"""

SAFETY_HAZARD_TERMS = {
    "sparks",
    "sparking",
    "burnt",
    "burning",
    "smoke",
    "overheating",
    "shock",
    "fire",
}

HIGH_URGENCY_TERMS = {
    "outage",
    "dead on arrival",
    "missed appointment",
    "never showed",
    "no show",
    "twice",
    "three times",
    "weeks",
    "urgent",
    "emergency",
    "water damage",
    "shattered",
}

MEDIUM_URGENCY_TERMS = {
    "delayed",
    "incomplete",
    "damaged",
    "defective",
    "wrong item",
    "missing",
    "cracked",
    "broken",
    "unresponsive",
    "refund",
    "replacement",
}


def assess_complaint_priority(
    subject: str,
    body: str,
    category: str = "Service",
    confidence: float | None = None,
) -> dict:
    """
    Evaluate priority ('High', 'Medium', 'Low') and target SLA hours (4, 24, 48).

    Compatible with Cura's PredictResponse fields ('category' and 'confidence').
    """
    combined = f"{subject or ''} {body or ''}".lower()
    score = 0
    reasons: list[str] = []

    safety_hits = sorted(term for term in SAFETY_HAZARD_TERMS if term in combined)
    if safety_hits:
        score += 4
        reasons.append(f"Safety/electrical hazard terms: {', '.join(safety_hits)}")

    high_hits = sorted(term for term in HIGH_URGENCY_TERMS if term in combined)
    if high_hits:
        score += 2 * len(high_hits)
        reasons.append(f"High-severity indicators: {', '.join(high_hits)}")

    med_hits = sorted(term for term in MEDIUM_URGENCY_TERMS if term in combined)
    if med_hits:
        score += len(med_hits)
        reasons.append(f"Standard issue terms: {', '.join(med_hits)}")

    human_triage_required = False
    if confidence is not None and confidence < 0.60:
        score += 1
        human_triage_required = True
        reasons.append(f"Low ML confidence ({confidence:.2f} < 0.60)")

    if safety_hits or score >= 4:
        priority = "High"
        sla_hours = 4
    elif score >= 2 or human_triage_required:
        priority = "Medium"
        sla_hours = 24
    else:
        priority = "Low"
        sla_hours = 48

    if not reasons:
        reasons.append(f"Routine {category} inquiry with no critical escalation cues.")

    return {
        "priority": priority,
        "score": score,
        "sla_hours": sla_hours,
        "escalation_recommended": priority == "High",
        "human_triage_required": human_triage_required,
        "reasons": reasons,
    }


def prioritize_batch(complaints: list[dict]) -> list[dict]:
    """Score and sort a list of complaint dicts from highest priority to lowest."""
    enriched = []
    for item in complaints:
        assessment = assess_complaint_priority(
            subject=item.get("subject", ""),
            body=item.get("body", ""),
            category=item.get("category", "Service"),
            confidence=item.get("confidence"),
        )
        enriched.append({**item, **assessment})

    return sorted(enriched, key=lambda row: (-row["score"], row["sla_hours"]))


if __name__ == "__main__":
    examples = [
        {"subject": "Charger sparks", "body": "Power brick smells burnt.", "category": "Product", "confidence": 0.91},
        {"subject": "Order issue", "body": "Need help with order.", "category": "Product", "confidence": 0.55},
        {"subject": "Return question", "body": "How do I return an unopened item?", "category": "Product", "confidence": 0.85},
    ]
    for row in prioritize_batch(examples):
        print(row["subject"], "->", row["priority"], f"(SLA {row['sla_hours']}h)", row["reasons"])

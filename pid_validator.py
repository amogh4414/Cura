"""
Cura - Product ID Validation & Normalization Module (Developer 2: feature/pid-validation)
----------------------------------------------------------------------------------------
Improves on basic single-PID regex detection by normalizing messy formats
(e.g., 'pid 1001', 'PID_1001', 'PID#1001'), validating numeric bounds, and
extracting multiple PIDs from a single complaint email.
"""

import re

# Matches messy customer-typed PIDs such as 'pid 1001', 'PID_1002', 'PID#42', 'PID-ABC'
CANDIDATE_PID_PATTERN = re.compile(r"\bpid[\s_#-]*([a-z0-9]+)\b", re.IGNORECASE)
MIN_PID_NUMBER = 1
MAX_PID_NUMBER = 999999


def normalize_pid(raw_pid: str) -> str | None:
    """
    Convert a raw PID string into canonical 'PID-<number>' format.
    Returns None if the token does not contain a valid positive integer in bounds.
    """
    if not raw_pid or not isinstance(raw_pid, str):
        return None

    match = re.fullmatch(r"\s*pid[\s_#-]*(\d+)\s*", raw_pid, re.IGNORECASE)
    if not match:
        return None

    number = int(match.group(1))
    if number < MIN_PID_NUMBER or number > MAX_PID_NUMBER:
        return None

    return f"PID-{number}"


def validate_pid(raw_pid: str) -> dict:
    """
    Validate a single PID string and return structured diagnostics.
    """
    if not raw_pid or not str(raw_pid).strip():
        return {"is_valid": False, "normalized_pid": None, "reason": "Empty PID value."}

    match = re.fullmatch(r"\s*pid[\s_#-]*([a-z0-9]+)\s*", str(raw_pid), re.IGNORECASE)
    if not match:
        return {
            "is_valid": False,
            "normalized_pid": None,
            "reason": "Must begin with 'PID' followed by digits.",
        }

    suffix = match.group(1)
    if not suffix.isdigit():
        return {
            "is_valid": False,
            "normalized_pid": None,
            "reason": "PID suffix must contain digits only.",
        }

    number = int(suffix)
    if number < MIN_PID_NUMBER or number > MAX_PID_NUMBER:
        return {
            "is_valid": False,
            "normalized_pid": None,
            "reason": f"PID number must be between {MIN_PID_NUMBER} and {MAX_PID_NUMBER}.",
        }

    return {
        "is_valid": True,
        "normalized_pid": f"PID-{number}",
        "reason": "Valid PID format.",
    }


def extract_and_validate_pids(subject: str, body: str) -> dict:
    """
    Scan both email subject and body for candidate PIDs, normalize valid ones,
    flag malformed tokens, and detect multi-product complaints.
    """
    combined = f"{subject or ''} {body or ''}"
    valid_pids: list[str] = []
    invalid_tokens: list[str] = []

    for match in CANDIDATE_PID_PATTERN.finditer(combined):
        raw_token = match.group(0).strip()
        check = validate_pid(raw_token)
        if check["is_valid"]:
            norm = check["normalized_pid"]
            if norm not in valid_pids:
                valid_pids.append(norm)
        else:
            if raw_token not in invalid_tokens:
                invalid_tokens.append(raw_token)

    return {
        "primary_pid": valid_pids[0] if valid_pids else None,
        "valid_pids": valid_pids,
        "invalid_tokens": invalid_tokens,
        "has_multiple_pids": len(valid_pids) > 1,
        "needs_manual_pid_check": len(invalid_tokens) > 0 or len(valid_pids) > 1,
    }


if __name__ == "__main__":
    samples = [
        ("Issue with pid 1001", "My mouse pid_1001 and keyboard PID#1002 both failed."),
        ("Broken device PID-0000", "Also tried PID-ABC from my receipt."),
        ("No product ID", "The technician missed our scheduled appointment."),
    ]
    for subj, body in samples:
        print(f"{subj!r} -> {extract_and_validate_pids(subj, body)}")

"""
CivicFix AI - Smart Priority Engine
-----------------------------------
Calculates a priority score (0-100) for a main issue based on:

1. Severity (40%)
2. Number of reports (30%)
3. Unresolved duration (20%)
4. Safety impact (10%)

The engine is intentionally simple and transparent for a hackathon demo.
All inputs are normalized to 0-100 before weighting.
"""

from __future__ import annotations

import math
from datetime import datetime
from typing import Dict, Optional


# =========================
# CONFIGURABLE WEIGHTS
# =========================
WEIGHT_SEVERITY = 0.40
WEIGHT_REPORTS = 0.30
WEIGHT_DURATION = 0.20
WEIGHT_SAFETY = 0.10

# Severity labels mapped to normalized scores (0-100)
SEVERITY_SCORES = {
    "Low": 25.0,
    "Medium": 50.0,
    "High": 75.0,
    "Critical": 100.0,
}

# Safety impact labels mapped to normalized scores (0-100)
# (Admin can adjust this later; for now we use clear defaults.)
SAFETY_SCORES = {
    "Low": 20.0,
    "Medium": 50.0,
    "High": 80.0,
    "Critical": 100.0,
}

# Category-based default safety impact (used when admin has not set one).
# Higher values = more likely to cause accidents or public danger.
CATEGORY_DEFAULT_SAFETY = {
    "Pothole": "High",
    "Drainage": "High",
    "Water Leakage": "Medium",
    "Streetlight": "High",
    "Garbage": "Medium",
    "Public Infrastructure": "Medium",
    "Other": "Medium",
}

# Report-count scoring:
# We use a logarithmic curve so the score rises quickly at first (1 -> 5 reports)
# but does not grow forever. It is capped at REPORT_COUNT_CAP.
REPORT_COUNT_CAP = 10


def clamp(value: float, min_value: float = 0.0, max_value: float = 100.0) -> float:
    """Keep a value inside a range (default 0-100)."""
    return max(min_value, min(max_value, value))


def normalize_severity(severity: Optional[str]) -> float:
    """Convert severity label to a normalized 0-100 score."""
    if not severity:
        return SEVERITY_SCORES["Medium"]
    return SEVERITY_SCORES.get(str(severity).strip().title(), SEVERITY_SCORES["Medium"])


def normalize_report_count(report_count: int, cap: int = REPORT_COUNT_CAP) -> float:
    """
    Convert number of reports into a normalized 0-100 score.

    We use a logarithmic method:
        score = log(report_count) / log(cap) * 100

    Examples (cap=10):
    - 1 report  -> 0
    - 5 reports -> ~69.9
    - 10 reports -> 100
    - >10 reports -> capped at 100
    """
    if report_count <= 1:
        return 0.0

    capped = min(report_count, cap)
    score = (math.log(capped) / math.log(cap)) * 100.0
    return round(clamp(score), 2)


def normalize_unresolved_duration(created_at: str, status: str, now: Optional[datetime] = None) -> float:
    """
    Convert unresolved age (in days) into a normalized 0-100 score.

    Simple rule:
    - 0 days unresolved  -> 0
    - 30+ days unresolved -> 100 (capped)
    - Resolved issues get 0 (no unresolved-duration pressure)

    This makes older unresolved issues rise in priority over time.
    """
    if str(status).strip().lower() == "resolved":
        return 0.0

    if not created_at:
        return 0.0

    now = now or datetime.now()
    try:
        if "T" in created_at:
            created_dt = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
            # compare naive/aware safely
            if created_dt.tzinfo is not None:
                now = now.astimezone(created_dt.tzinfo)
        else:
            created_dt = datetime.strptime(created_at, "%Y-%m-%d %H:%M:%S")
    except Exception:
        # If format is unexpected, don't break the app.
        return 0.0

    age_days = max(0.0, (now - created_dt).total_seconds() / 86400.0)
    score = (min(age_days, 30.0) / 30.0) * 100.0
    return round(clamp(score), 2)


def get_default_safety_label(category: str) -> str:
    """Return a default safety impact label based on issue category."""
    return CATEGORY_DEFAULT_SAFETY.get(category, "Medium")


def normalize_safety_impact(category: str, safety_impact: Optional[str] = None) -> float:
    """
    Convert safety impact to a normalized 0-100 score.
    If no safety impact is explicitly provided, we use a category default.
    """
    label = safety_impact or get_default_safety_label(category)
    return SAFETY_SCORES.get(str(label).strip().title(), SAFETY_SCORES["Medium"])


def classify_priority(score: float) -> str:
    """Map numeric score to a priority label."""
    if score >= 80:
        return "Critical"
    if score >= 60:
        return "High"
    if score >= 40:
        return "Medium"
    return "Low"


def calculate_priority_score(
    *,
    severity: str,
    report_count: int,
    created_at: str,
    status: str,
    category: str,
    safety_impact: Optional[str] = None,
    now: Optional[datetime] = None,
) -> Dict[str, object]:
    """
    Calculate the final priority score and return a full breakdown.

    Formula:
        Priority Score =
            (Severity Score * 0.40)
          + (Report Score   * 0.30)
          + (Duration Score * 0.20)
          + (Safety Score   * 0.10)
    """
    severity_score = normalize_severity(severity)
    report_score = normalize_report_count(report_count)
    duration_score = normalize_unresolved_duration(created_at, status, now=now)
    safety_score = normalize_safety_impact(category, safety_impact)

    final_score = (
        (severity_score * WEIGHT_SEVERITY)
        + (report_score * WEIGHT_REPORTS)
        + (duration_score * WEIGHT_DURATION)
        + (safety_score * WEIGHT_SAFETY)
    )
    final_score = round(clamp(final_score), 2)

    return {
        "priority_score": final_score,
        "priority_label": classify_priority(final_score),
        "severity_score": severity_score,
        "report_score": report_score,
        "duration_score": duration_score,
        "safety_score": safety_score,
        "weights": {
            "severity": WEIGHT_SEVERITY,
            "reports": WEIGHT_REPORTS,
            "duration": WEIGHT_DURATION,
            "safety": WEIGHT_SAFETY,
        },
        "inputs": {
            "severity": severity,
            "report_count": report_count,
            "created_at": created_at,
            "status": status,
            "category": category,
            "safety_impact": safety_impact or get_default_safety_label(category),
        },
    }

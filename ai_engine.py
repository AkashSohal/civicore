"""
CivicFix AI - Duplicate Detection Engine
----------------------------------------
This module compares a new complaint with existing complaints/issues and finds
potential duplicates using three factors:

1. Category matching (same category or not)
2. Location proximity (Haversine distance in meters)
3. Description similarity (TF-IDF + cosine similarity)

All logic runs locally (no paid APIs).
"""

from __future__ import annotations

import math
import re
from typing import Dict, List, Optional

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity


# =========================
# CONFIGURABLE THRESHOLDS
# =========================
# Distance (in meters) within which two complaints are considered "very close".
# The location score becomes 100 at 0m and 0 at/after MAX_DISTANCE_METERS.
MAX_DISTANCE_METERS = 100.0

# Combined score thresholds (0-100)
STRONG_DUPLICATE_THRESHOLD = 75.0
POSSIBLE_DUPLICATE_THRESHOLD = 50.0

# Weights for the final score (must add up to 1.0)
WEIGHT_LOCATION = 0.50
WEIGHT_DESCRIPTION = 0.35
WEIGHT_CATEGORY = 0.15


# A small set of common English stop words (kept local/simple for beginners).
STOP_WORDS = {
    "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
    "and", "or", "but", "if", "then", "so", "because", "as", "of", "at",
    "by", "for", "with", "about", "into", "through", "during", "before",
    "after", "above", "below", "to", "from", "up", "down", "in", "out",
    "on", "off", "over", "under", "again", "further", "here", "there",
    "when", "where", "why", "how", "all", "each", "few", "more", "most",
    "other", "some", "such", "no", "nor", "not", "only", "own", "same",
    "than", "too", "very", "can", "will", "just", "should", "now", "it",
    "its", "this", "that", "these", "those", "i", "you", "he", "she",
    "they", "we", "them", "his", "her", "their", "our", "my", "your",
    "me", "us", "near", "has", "have", "had", "do", "does", "did",
}


def preprocess_text(text: str) -> str:
    """
    Clean and normalize text for comparison.
    Steps:
    - lowercase
    - remove punctuation/numbers (keep letters/spaces)
    - remove stop words
    - collapse extra spaces
    """
    if not text:
        return ""

    text = text.lower()
    # Keep letters and spaces only (simple and beginner-friendly)
    text = re.sub(r"[^a-z\s]", " ", text)
    tokens = [token for token in text.split() if token not in STOP_WORDS and len(token) > 1]
    return " ".join(tokens)


def haversine_distance_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """
    Calculate the distance between two latitude/longitude points in meters.

    Uses the Haversine formula:
    - convert degrees to radians
    - compute the great-circle distance on Earth
    """
    radius_earth_m = 6371000.0  # Earth radius in meters

    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    delta_phi = math.radians(lat2 - lat1)
    delta_lambda = math.radians(lon2 - lon1)

    a = (
        math.sin(delta_phi / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(delta_lambda / 2) ** 2
    )
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return radius_earth_m * c


def calculate_location_score(
    lat1: Optional[float],
    lon1: Optional[float],
    lat2: Optional[float],
    lon2: Optional[float],
    max_distance_meters: float = MAX_DISTANCE_METERS,
) -> Dict[str, Optional[float]]:
    """
    Convert distance into a 0-100 location similarity score.
    - Same point => 100
    - At or beyond max_distance_meters => 0
    - If coordinates are missing, we return a neutral score (50) so that
      description/category can still help identify duplicates.
    """
    if None in (lat1, lon1, lat2, lon2):
        return {
            "distance_meters": None,
            "location_score": 50.0,  # neutral when GPS is unavailable
            "has_coordinates": False,
        }

    distance = haversine_distance_meters(float(lat1), float(lon1), float(lat2), float(lon2))

    if distance >= max_distance_meters:
        score = 0.0
    else:
        # Linear decay: closer = higher score
        score = (1 - (distance / max_distance_meters)) * 100.0

    return {
        "distance_meters": round(distance, 2),
        "location_score": round(max(0.0, min(100.0, score)), 2),
        "has_coordinates": True,
    }


def calculate_description_similarity(text1: str, text2: str) -> float:
    """
    Calculate description similarity (0-100) using TF-IDF + cosine similarity.

    Why TF-IDF?
    - It turns text into numbers based on important words.
    - Cosine similarity then measures how similar the two descriptions are.
    """
    clean1 = preprocess_text(text1)
    clean2 = preprocess_text(text2)

    # If both are empty after cleaning, we cannot compare meaningfully.
    if not clean1 and not clean2:
        return 0.0

    # If one is empty, similarity is low.
    if not clean1 or not clean2:
        return 0.0

    try:
        vectorizer = TfidfVectorizer()
        tfidf_matrix = vectorizer.fit_transform([clean1, clean2])
        similarity = cosine_similarity(tfidf_matrix[0:1], tfidf_matrix[1:2])[0][0]
        return round(float(similarity) * 100.0, 2)
    except ValueError:
        # This can happen if the text has no usable tokens.
        return 0.0


def calculate_category_score(category1: str, category2: str) -> float:
    """Return 100 if categories match, otherwise 0."""
    if not category1 or not category2:
        return 0.0
    return 100.0 if category1.strip().lower() == category2.strip().lower() else 0.0


def classify_match(combined_score: float) -> str:
    """Classify the combined score into a human-friendly label."""
    if combined_score >= STRONG_DUPLICATE_THRESHOLD:
        return "Strong Potential Duplicate"
    if combined_score >= POSSIBLE_DUPLICATE_THRESHOLD:
        return "Possible Duplicate"
    return "Separate Complaint"


def compare_complaints(new_complaint: Dict, existing_complaint: Dict) -> Dict:
    """
    Compare two complaints and return a full score breakdown.

    Combined score formula:
        (Location Score * 0.50) + (Description Score * 0.35) + (Category Score * 0.15)
    """
    category_score = calculate_category_score(
        new_complaint.get("category", ""),
        existing_complaint.get("category", ""),
    )

    location_result = calculate_location_score(
        new_complaint.get("latitude"),
        new_complaint.get("longitude"),
        existing_complaint.get("latitude"),
        existing_complaint.get("longitude"),
        max_distance_meters=MAX_DISTANCE_METERS,
    )

    description_score = calculate_description_similarity(
        new_complaint.get("description", ""),
        existing_complaint.get("description", ""),
    )

    combined_score = (
        (location_result["location_score"] * WEIGHT_LOCATION)
        + (description_score * WEIGHT_DESCRIPTION)
        + (category_score * WEIGHT_CATEGORY)
    )
    combined_score = round(combined_score, 2)

    return {
        "source_complaint_id": new_complaint.get("complaint_id"),
        "target_complaint_id": existing_complaint.get("complaint_id"),
        "category_match": 1 if category_score == 100.0 else 0,
        "category_score": category_score,
        "distance_meters": location_result["distance_meters"],
        "location_score": location_result["location_score"],
        "description_score": description_score,
        "combined_score": combined_score,
        "classification": classify_match(combined_score),
        "has_coordinates": location_result["has_coordinates"],
    }


def find_duplicate_candidates(
    new_complaint: Dict,
    existing_issues: List[Dict],
    min_score: float = POSSIBLE_DUPLICATE_THRESHOLD,
) -> List[Dict]:
    """
    Compare a new complaint against existing issues (main issue records).

    Each issue is represented by a representative complaint (location/description/category).
    Returns candidates with score >= min_score, sorted highest score first.

    We keep this simple: compare against issues in the same category first (most relevant),
    but still allow other categories to be scored if needed. For performance and clarity,
    we only evaluate same-category issues by default.
    """
    candidates: List[Dict] = []

    for issue in existing_issues:
        # Skip comparing against the same issue/complaint if it ever appears
        if issue.get("representative_complaint_id") == new_complaint.get("complaint_id"):
            continue

        # Only compare same-category issues (category is a strong civic-issue signal)
        if str(issue.get("category", "")).strip().lower() != str(new_complaint.get("category", "")).strip().lower():
            continue

        # Build a comparison record from the issue's representative data
        representative = {
            "complaint_id": issue.get("representative_complaint_id"),
            "category": issue.get("category"),
            "description": issue.get("representative_description", ""),
            "latitude": issue.get("latitude"),
            "longitude": issue.get("longitude"),
        }

        result = compare_complaints(new_complaint, representative)
        result["target_issue_id"] = issue.get("issue_id")

        # Extra safety: avoid suggesting merges for clearly different physical locations
        # when both coordinates are known and distance is beyond the configured max.
        distance = result.get("distance_meters")
        if distance is not None and distance > MAX_DISTANCE_METERS:
            # Keep the score (for transparency) but do not treat as duplicate candidate.
            # This prevents auto-suggesting merges for same-category issues far apart.
            continue

        if result["combined_score"] >= min_score:
            candidates.append(result)

    # Highest score first
    candidates.sort(key=lambda x: x["combined_score"], reverse=True)
    return candidates


def get_thresholds() -> Dict[str, float]:
    """Expose thresholds/config so the UI or admin can display them."""
    return {
        "max_distance_meters": MAX_DISTANCE_METERS,
        "strong_duplicate_threshold": STRONG_DUPLICATE_THRESHOLD,
        "possible_duplicate_threshold": POSSIBLE_DUPLICATE_THRESHOLD,
        "weight_location": WEIGHT_LOCATION,
        "weight_description": WEIGHT_DESCRIPTION,
        "weight_category": WEIGHT_CATEGORY,
    }

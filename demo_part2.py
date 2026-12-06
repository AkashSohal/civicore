"""
CivicFix AI - Part 2 Demo / Test Scenario
-----------------------------------------
This script demonstrates:
1. Duplicate detection signals (category + location proximity + description similarity)
2. Main issue grouping (original complaints preserved)
3. Priority score increasing as report count grows (1 -> 5 reports)
4. Critical pothole ranking higher than minor garbage issue

Run:
    python demo_part2.py

Note: This uses the Supabase PostgreSQL backend via the project database.py layer.
"""

from datetime import datetime, timedelta

from ai_engine import compare_complaints, get_thresholds
from database import (
    count_reports_for_issue,
    create_complaint,
    create_issue,
    generate_complaint_id,
    generate_issue_id,
    get_complaint_by_id,
    get_issue_by_id,
    init_db,
    link_complaint_to_issue,
    save_duplicate_suggestion,
    transfer_issue_complaints,
    mark_issue_merged,
    set_duplicate_suggestion_status,
    update_issue,
    update_issue_priority,
    sync_complaint_priority_for_issue,
)
from priority_engine import calculate_priority_score, get_default_safety_label


def now_str(offset_minutes=0):
    return (datetime.now() + timedelta(minutes=offset_minutes)).strftime("%Y-%m-%d %H:%M:%S")


def make_complaint(category, description, location_name, lat, lon, name, minutes_offset=0):
    complaint_id = generate_complaint_id()
    data = {
        "complaint_id": complaint_id,
        "citizen_name": name,
        "mobile_number": "9999999999",
        "category": category,
        "description": description,
        "location_name": location_name,
        "latitude": lat,
        "longitude": lon,
        "status": "Pending",
        "priority": "Normal",
        "created_at": now_str(minutes_offset),
    }
    create_complaint(data)
    return data


def make_issue_for_complaint(complaint, severity="Medium"):
    issue_id = generate_issue_id()
    issue = {
        "issue_id": issue_id,
        "category": complaint["category"],
        "title": f"{complaint['category']} issue at {complaint['location_name']}",
        "description": complaint["description"],
        "location_name": complaint["location_name"],
        "latitude": complaint["latitude"],
        "longitude": complaint["longitude"],
        "status": "Pending",
        "severity": severity,
        "safety_impact": get_default_safety_label(complaint["category"]),
        "priority_score": 0,
        "priority_label": "Low",
        "report_count": 1,
        "representative_complaint_id": complaint["complaint_id"],
        "created_at": complaint["created_at"],
        "updated_at": complaint["created_at"],
    }
    create_issue(issue)
    link_complaint_to_issue(issue_id, complaint["complaint_id"], "Primary")
    recalc_issue(issue_id)
    return issue_id


def recalc_issue(issue_id):
    issue = get_issue_by_id(issue_id)
    report_count = count_reports_for_issue(issue_id)
    result = calculate_priority_score(
        severity=issue["severity"],
        report_count=report_count,
        created_at=issue["created_at"],
        status=issue["status"],
        category=issue["category"],
        safety_impact=issue["safety_impact"],
    )
    update_issue_priority(issue_id, result["priority_score"], result["priority_label"], report_count)
    sync_complaint_priority_for_issue(issue_id, result["priority_label"])
    return result


def print_issue(issue_id, label):
    issue = get_issue_by_id(issue_id)
    print(f"\n{label}")
    print(f"  Issue: {issue['issue_id']} | Category: {issue['category']} | Severity: {issue['severity']} | Safety: {issue['safety_impact']}")
    print(f"  Reports linked: {count_reports_for_issue(issue_id)}")
    print(f"  Priority: {issue['priority_score']} ({issue['priority_label']})")


def main():
    init_db()
    print("=== CIVICFIX AI PART 2 DEMO ===")
    print("Thresholds/config:", get_thresholds())

    # --- Scenario A: same pothole reported 5 times ---
    pothole_reports = [
        ("Ravi", "Large pothole near the bus stop causing traffic.", "Main Road, Bidar", 17.9133, 77.5300),
        ("Asha", "Deep hole on the road near the bus stand, dangerous for bikes.", "Near Main Road, Bidar", 17.91335, 77.53005),
        ("Imran", "Damaged road with a big pothole near bus stop.", "Main Road, Bidar", 17.91328, 77.53002),
        ("Meena", "Huge pothole on main road by the bus stand, needs repair.", "Main Road Bus Stand, Bidar", 17.91332, 77.53008),
        ("Suresh", "Road is broken with deep pothole close to bus stop.", "Main Road, Bidar", 17.91331, 77.52996),
    ]

    print("\n--- Scenario A: 5 citizens report the same pothole ---")
    created = []
    for i, (name, desc, loc, lat, lon) in enumerate(pothole_reports, start=1):
        c = make_complaint("Pothole", desc, loc, lat, lon, name, minutes_offset=i)
        created.append(c)
        print(f"Created complaint {c['complaint_id']} ({name})")

    # Show similarity comparison between first two complaints
    cmp_result = compare_complaints(created[0], created[1])
    print("\nSimilarity check (Complaint 1 vs Complaint 2):")
    print(f"  Category score: {cmp_result['category_score']}")
    print(f"  Distance (m): {cmp_result['distance_meters']}")
    print(f"  Location score: {cmp_result['location_score']}")
    print(f"  Description score: {cmp_result['description_score']}")
    print(f"  Combined score: {cmp_result['combined_score']} ({cmp_result['classification']})")

    # Create main issue for first complaint (reports=1)
    main_issue_id = make_issue_for_complaint(created[0], severity="High")
    print_issue(main_issue_id, "After 1 report (initial):")

    # Create issues for remaining complaints and confirm duplicates into main issue
    for idx, complaint in enumerate(created[1:], start=2):
        source_issue_id = make_issue_for_complaint(complaint, severity="High")
        # Compare and "store" a suggestion (simulating detection)
        score = compare_complaints(complaint, created[0])
        suggestion_id = save_duplicate_suggestion({
            "source_complaint_id": complaint["complaint_id"],
            "source_issue_id": source_issue_id,
            "target_issue_id": main_issue_id,
            "category_score": score["category_score"],
            "location_score": score["location_score"],
            "description_score": score["description_score"],
            "distance_meters": score["distance_meters"],
            "combined_score": score["combined_score"],
            "classification": score["classification"],
            "created_at": now_str(),
        })
        # Admin confirms duplicate (demo)
        transfer_issue_complaints(source_issue_id, main_issue_id)
        mark_issue_merged(source_issue_id, main_issue_id)
        set_duplicate_suggestion_status(suggestion_id, "Confirmed")
        recalc_issue(main_issue_id)
        print_issue(main_issue_id, f"After {idx} reports (duplicate confirmed):")

    # --- Scenario B: minor garbage issue (should rank lower) ---
    print("\n--- Scenario B: Minor garbage issue (single report) ---")
    garbage = make_complaint(
        "Garbage",
        "Small garbage pile near park gate.",
        "City Park Gate, Bidar",
        17.9200, 77.5400,
        "Kiran",
        minutes_offset=20,
    )
    garbage_issue_id = make_issue_for_complaint(garbage, severity="Low")
    # Make safety impact lower for demo clarity (Supabase-backed update)
    update_issue(garbage_issue_id, safety_impact="Low")
    recalc_issue(garbage_issue_id)
    print_issue(garbage_issue_id, "Garbage issue (minor, 1 report):")

    # --- Comparison summary ---
    pothole_issue = get_issue_by_id(main_issue_id)
    garbage_issue = get_issue_by_id(garbage_issue_id)
    print("\n--- Comparison ---")
    print(f"Pothole ({pothole_issue['issue_id']}): score={pothole_issue['priority_score']} label={pothole_issue['priority_label']} reports={count_reports_for_issue(main_issue_id)}")
    print(f"Garbage ({garbage_issue['issue_id']}): score={garbage_issue['priority_score']} label={garbage_issue['priority_label']} reports={count_reports_for_issue(garbage_issue_id)}")
    if pothole_issue['priority_score'] > garbage_issue['priority_score']:
        print("Result: Critical/high pothole ranks higher than minor garbage issue. ✅")
    else:
        print("Result: Check scoring inputs.")

    print("\nDemo complete. Open the admin dashboard to review issues and duplicate suggestions.")


if __name__ == "__main__":
    main()

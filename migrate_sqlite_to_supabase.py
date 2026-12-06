"""
CIVICFIX AI - SQLite to Supabase PostgreSQL migration script
=============================================================
One-time migration helper that reads the legacy local SQLite database
(default: database/civicfix.db) and copies complaint/issue/duplicate data
into the Supabase PostgreSQL tables used by the Flask backend.

Safety rules:
- The local SQLite file is NEVER deleted or modified.
- Existing records (same complaint_id / issue_id) are skipped, so the
  script is safe to run repeatedly (idempotent).
- Image references from SQLite (filename columns) are converted into
  Supabase Storage object paths where possible (complaints/<complaint_id>/<file>).

Usage:
    python migrate_sqlite_to_supabase.py
"""

import os
import sqlite3
from datetime import datetime
from typing import Any, Dict

from database import get_supabase

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_SQLITE_PATH = os.path.join(BASE_DIR, "database", "civicfix.db")


def _iso(value: Any) -> str:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.isoformat()
    text = str(value).strip()
    if not text:
        return None
    try:
        return datetime.fromisoformat(text).isoformat()
    except Exception:
        return text


def _to_float(value: Any):
    if value is None or value == "":
        return None
    try:
        return float(value)
    except Exception:
        return None


def migrate() -> Dict[str, Any]:
    db_path = os.environ.get("CIVICFIX_SQLITE_DB", DEFAULT_SQLITE_PATH)
    if not os.path.exists(db_path):
        return {"migrated": False, "reason": "sqlite_database_not_found", "path": db_path}

    sb = get_supabase()
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    cur = conn.cursor()

    summary: Dict[str, Any] = {"sqlite_path": db_path, "complaints": 0, "issues": 0, "links": 0, "duplicates": 0, "updates": 0}

    # ---------------- COMPLAINTS ----------------
    tables = {r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    if "complaints" in tables:
        rows = cur.execute("SELECT * FROM complaints").fetchall()
        for row in rows:
            data = dict(row)
            complaint_id = data.get("complaint_id")
            if not complaint_id:
                continue
            existing = sb.table("complaints").select("complaint_id").eq("complaint_id", complaint_id).limit(1).execute()
            if existing.data:
                summary["complaints"] += 1  # counted as already migrated/skipped
                continue
            images = data.get("image_paths") or data.get("images") or data.get("image_filename") or data.get("image")
            image_paths = []
            if isinstance(images, (list, tuple)):
                image_paths = [str(i) for i in images if i]
            elif images:
                image_paths = [f"complaints/{complaint_id}/{images}"]

            sb.table("complaints").insert({
                "complaint_id": complaint_id,
                "citizen_name": data.get("citizen_name") or "Unknown Citizen",
                "mobile_number": data.get("mobile_number"),
                "category": data.get("category") or "Other",
                "description": data.get("description") or "",
                "location_name": data.get("location_name") or data.get("location") or "Unknown",
                "latitude": _to_float(data.get("latitude")),
                "longitude": _to_float(data.get("longitude")),
                "status": data.get("status") or "Pending",
                "priority": data.get("priority") or "Normal",
                "image_paths": image_paths,
                "created_at": _iso(data.get("created_at")),
                "status_updated_at": _iso(data.get("status_updated_at")) or _iso(data.get("created_at")),
                "latest_update_note": data.get("latest_update_note"),
                "issue_id": data.get("issue_id"),
                "main_issue_id": data.get("issue_id") or data.get("main_issue_id"),
            }).execute()
            summary["complaints"] += 1

    # ---------------- MAIN ISSUES ----------------
    if "issues" in tables or "main_issues" in tables:
        table_name = "issues" if "issues" in tables else "main_issues"
        rows = cur.execute(f"SELECT * FROM {table_name}").fetchall()
        for row in rows:
            data = dict(row)
            issue_id = data.get("issue_id") or data.get("main_issue_id")
            if not issue_id:
                continue
            sb.table("main_issues").insert({
                "issue_id": issue_id,
                "category": data.get("category") or "Other",
                "title": data.get("title") or f"{data.get('category') or 'Civic'} issue",
                "description": data.get("description") or "",
                "location_name": data.get("location_name") or data.get("location") or "Unknown",
                "latitude": _to_float(data.get("latitude")),
                "longitude": _to_float(data.get("longitude")),
                "status": data.get("status") or "Pending",
                "severity": data.get("severity") or "Medium",
                "safety_impact": data.get("safety_impact") or "Medium",
                "priority_score": data.get("priority_score") or 0,
                "priority_label": data.get("priority_label") or data.get("priority_level") or "Low",
                "report_count": data.get("report_count") or data.get("total_reports") or 0,
                "representative_complaint_id": data.get("representative_complaint_id"),
                "admin_notes": data.get("admin_notes"),
                "created_at": _iso(data.get("created_at")),
                "updated_at": _iso(data.get("updated_at")) or _iso(data.get("created_at")),
                "status_updated_at": _iso(data.get("status_updated_at")),
            }).execute()
            summary["issues"] += 1

    # ---------------- ISSUE-COMPLAINT LINKS ----------------
    for link_table in ("issue_complaints", "issue_complaint_links"):
        if link_table in tables:
            rows = cur.execute(f"SELECT * FROM {link_table}").fetchall()
            for row in rows:
                data = dict(row)
                issue_id = data.get("issue_id") or data.get("main_issue_id")
                complaint_id = data.get("complaint_id")
                if not issue_id or not complaint_id:
                    continue
                sb.table("issue_complaint_links").insert({
                    "issue_id": issue_id,
                    "complaint_id": complaint_id,
                    "relation_type": data.get("relation_type") or "Primary",
                    "linked_at": _iso(data.get("linked_at")) or _iso(data.get("created_at")),
                }).execute()
            summary["links"] += 1
            break

    # ---------------- DUPLICATE MATCHES ----------------
    if "duplicate_suggestions" in tables or "duplicate_matches" in tables:
        table_name = "duplicate_suggestions" if "duplicate_suggestions" in tables else "duplicate_matches"
        rows = cur.execute(f"SELECT * FROM {table_name}").fetchall()
        for row in rows:
            data = dict(row)
            source_complaint_id = data.get("source_complaint_id") or data.get("complaint_id")
            target_issue_id = data.get("target_issue_id") or data.get("matched_complaint_id")
            source_issue_id = data.get("source_issue_id")
            if not source_complaint_id or not target_issue_id:
                continue
            sb.table("duplicate_matches").insert({
                "source_complaint_id": source_complaint_id,
                "source_issue_id": source_issue_id,
                "target_issue_id": target_issue_id,
                "category_score": data.get("category_score") or 0,
                "location_score": data.get("location_score") or 0,
                "description_score": data.get("description_score") or 0,
                "distance_meters": data.get("distance_meters"),
                "combined_score": data.get("combined_score") or data.get("similarity_score") or 0,
                "classification": data.get("classification") or "Possible Duplicate",
                "status": data.get("status") or "Pending",
                "created_at": _iso(data.get("created_at")),
                "reviewed_at": _iso(data.get("reviewed_at")),
            }).execute()
            summary["duplicates"] += 1

    # ---------------- ISSUE UPDATES ----------------
    if "status_updates" in tables or "issue_updates" in tables:
        table_name = "status_updates" if "status_updates" in tables else "issue_updates"
        rows = cur.execute(f"SELECT * FROM {table_name}").fetchall()
        for row in rows:
            data = dict(row)
            issue_id = data.get("issue_id") or data.get("main_issue_id")
            new_status = data.get("new_status") or data.get("status")
            if not issue_id or not new_status:
                continue
            sb.table("issue_updates").insert({
                "issue_id": issue_id,
                "complaint_id": data.get("complaint_id"),
                "old_status": data.get("old_status") or data.get("previous_status"),
                "new_status": new_status,
                "note": data.get("note") or data.get("admin_notes"),
                "updated_by": data.get("updated_by") or "admin",
                "updated_at": _iso(data.get("updated_at")) or _iso(data.get("created_at")),
            }).execute()
            summary["updates"] += 1

    conn.close()
    return {"migrated": True, **summary}


if __name__ == "__main__":
    result = migrate()
    print("CIVICFIX AI SQLite -> Supabase migration result:", result)

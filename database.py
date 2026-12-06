
import os
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from dotenv import load_dotenv
from werkzeug.security import check_password_hash, generate_password_hash

try:
    import httpx
    from supabase import ClientOptions, create_client
except Exception:  # pragma: no cover
    create_client = None
    ClientOptions = None

load_dotenv()

SUPABASE_URL = os.environ.get("SUPABASE_URL", "").strip()
# Backend-only key (service role key). Never expose in frontend.
SUPABASE_KEY = (os.environ.get("SUPABASE_KEY", "") or os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")).strip()
SUPABASE_BUCKET = os.environ.get("SUPABASE_BUCKET", "civicfix-images").strip() or "civicfix-images"

_sb = None


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _to_float(value: Any) -> Optional[float]:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except Exception:
        return None


def _normalize_complaint(row: Dict[str, Any]) -> Dict[str, Any]:
    if not row:
        return row
    row = dict(row)
    if row.get("image_paths") is None or not isinstance(row.get("image_paths"), list):
        row["image_paths"] = []
    return row


def get_supabase():
    global _sb
    if _sb is not None:
        return _sb
    if not SUPABASE_URL or not SUPABASE_KEY:
        raise RuntimeError("Supabase is not configured. Set SUPABASE_URL and SUPABASE_KEY in your .env file.")
    if create_client is None:
        raise RuntimeError("supabase package is not installed. Run: pip install -r requirements.txt")
    # Flask's dev server handles requests in multiple threads. A shared HTTP/2
    # connection is not thread-safe (hpack state races), so force HTTP/1.1 for
    # the shared client used by all request threads.
    options = None
    if ClientOptions is not None:
        options = ClientOptions(
            httpx_client=httpx.Client(
                http2=False,
                timeout=httpx.Timeout(60.0, connect=15.0),
                limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
            )
        )
    _sb = create_client(SUPABASE_URL, SUPABASE_KEY, options) if options else create_client(SUPABASE_URL, SUPABASE_KEY)
    return _sb


def get_db_connection():
    """Backward-compatible name. Returns Supabase client."""
    return get_supabase()


def _ensure_admin_user():
    sb = get_supabase()
    res = sb.table("users").select("id").eq("username", "admin").limit(1).execute()
    if res.data:
        return
    sb.table("users").insert({
        "username": "admin",
        "password_hash": generate_password_hash("admin123"),
        "role": "admin",
        "created_at": _now_iso(),
    }).execute()


def init_db():
    """Schema is managed via supabase_schema.sql. Validate connection + seed admin."""
    sb = get_supabase()
    sb.table("users").select("id").limit(1).execute()
    _ensure_admin_user()


# =========================
# STORAGE
# =========================

def upload_complaint_image(file_bytes: bytes, storage_path: str, content_type: str) -> str:
    sb = get_supabase()
    sb.storage.from_(SUPABASE_BUCKET).upload(
        storage_path,
        file_bytes,
        {"content-type": content_type or "application/octet-stream", "upsert": False},
    )
    return storage_path


def get_signed_image_url(storage_path: str, expires_in: int = 3600) -> Optional[str]:
    if not storage_path:
        return None
    sb = get_supabase()
    try:
        res = sb.storage.from_(SUPABASE_BUCKET).create_signed_url(storage_path, expires_in)
        if isinstance(res, dict):
            return res.get("signedURL") or res.get("signedUrl") or res.get("signed_url")
        return getattr(res, "signedURL", None) or getattr(res, "signed_url", None)
    except Exception:
        try:
            pub = sb.storage.from_(SUPABASE_BUCKET).get_public_url(storage_path)
            if isinstance(pub, dict):
                return pub.get("publicUrl") or pub.get("publicURL") or pub.get("public_url")
            if isinstance(pub, str):
                return pub
            return getattr(pub, "publicUrl", None)
        except Exception:
            return None


def get_images_for_complaint(complaint_id: str) -> List[Dict[str, str]]:
    complaint = get_complaint_by_id(complaint_id)
    if not complaint:
        return []
    paths = complaint.get("image_paths") or []
    out = []
    for pth in paths:
        if not pth:
            continue
        out.append({
            "path": pth,
            "url": get_signed_image_url(pth) or "",
            "filename": os.path.basename(pth),
        })
    return out


def append_complaint_images(complaint_id: str, storage_paths: List[str]):
    if not storage_paths:
        return
    complaint = get_complaint_by_id(complaint_id)
    existing = (complaint or {}).get("image_paths") or []
    merged = list(existing) + [p for p in storage_paths if p]
    sb = get_supabase()
    sb.table("complaints").update({"image_paths": merged}).eq("complaint_id", complaint_id).execute()


# =========================
# COMPLAINTS
# =========================

def generate_complaint_id() -> str:
    sb = get_supabase()
    year = datetime.now().year
    prefix = f"CF-{year}-"
    res = sb.table("complaints").select("complaint_id").like("complaint_id", f"{prefix}%").order("id", desc=True).limit(1).execute()
    rows = res.data or []
    if rows:
        try:
            last_number = int(str(rows[0]["complaint_id"]).split("-")[-1])
            next_number = last_number + 1
        except Exception:
            next_number = 1
    else:
        next_number = 1
    return f"{prefix}{next_number:04d}"


def create_complaint(data: Dict[str, Any]) -> str:
    sb = get_supabase()
    payload = {
        "complaint_id": data["complaint_id"],
        "citizen_name": data["citizen_name"],
        "mobile_number": data.get("mobile_number"),
        "category": data["category"],
        "description": data["description"],
        "location_name": data["location_name"],
        "latitude": _to_float(data.get("latitude")),
        "longitude": _to_float(data.get("longitude")),
        "status": data.get("status", "Pending"),
        "priority": data.get("priority", "Normal"),
        "main_issue_id": data.get("main_issue_id"),
        "severity": data.get("severity"),
        "safety_impact": data.get("safety_impact"),
        "priority_score": data.get("priority_score"),
        "created_at": data.get("created_at") or _now_iso(),
        "issue_id": data.get("issue_id"),
        "status_updated_at": data.get("status_updated_at") or data.get("created_at") or _now_iso(),
        "latest_update_note": data.get("latest_update_note"),
        "image_paths": data.get("image_paths") or [],
    }
    sb.table("complaints").insert(payload).execute()
    return data["complaint_id"]


def save_complaint_image(complaint_id: str, image_filename: str):
    # legacy local-storage function name retained for compatibility (no-op)
    return None


def get_complaint_by_id(complaint_id: str) -> Optional[Dict[str, Any]]:
    sb = get_supabase()
    res = sb.table("complaints").select("*").eq("complaint_id", complaint_id).limit(1).execute()
    rows = res.data or []
    return _normalize_complaint(rows[0]) if rows else None


def get_stats() -> Dict[str, int]:
    sb = get_supabase()
    total = (sb.table("complaints").select("id", count="exact").limit(1).execute().count) or 0
    issue_count = (sb.table("main_issues").select("id", count="exact").limit(1).execute().count) or 0
    if issue_count > 0:
        resolved = (sb.table("main_issues").select("id", count="exact").eq("status", "Resolved").limit(1).execute().count) or 0
        pending = (sb.table("main_issues").select("id", count="exact").in_("status", ["Pending", "In Progress"]).limit(1).execute().count) or 0
        high_priority = (sb.table("main_issues").select("id", count="exact").in_("priority_label", ["High", "Critical"]).in_("status", ["Pending", "In Progress"]).limit(1).execute().count) or 0
    else:
        resolved = (sb.table("complaints").select("id", count="exact").eq("status", "Resolved").limit(1).execute().count) or 0
        pending = (sb.table("complaints").select("id", count="exact").neq("status", "Resolved").limit(1).execute().count) or 0
        high_priority = (sb.table("complaints").select("id", count="exact").in_("priority", ["High", "Critical"]).neq("status", "Resolved").limit(1).execute().count) or 0
    return {"total": total, "resolved": resolved, "pending": pending, "high_priority": high_priority}


def get_recent_complaints(limit: int = 5) -> List[Dict[str, Any]]:
    sb = get_supabase()
    res = sb.table("complaints").select("*").order("id", desc=True).limit(limit).execute()
    return [_normalize_complaint(r) for r in (res.data or [])]


# =========================
# AUTH
# =========================

def get_user_by_username(username: str) -> Optional[Dict[str, Any]]:
    sb = get_supabase()
    res = sb.table("users").select("*").eq("username", username).limit(1).execute()
    rows = res.data or []
    return rows[0] if rows else None


def verify_user(username: str, password: str):
    user = get_user_by_username(username)
    if not user:
        return None
    if check_password_hash(user["password_hash"], password):
        return user
    return None


# =========================
# ISSUES
# =========================

def generate_issue_id() -> str:
    sb = get_supabase()
    res = sb.table("main_issues").select("issue_id").order("id", desc=True).limit(1).execute()
    rows = res.data or []
    if rows and rows[0].get("issue_id"):
        try:
            next_number = int(str(rows[0]["issue_id"]).split("-")[-1]) + 1
        except Exception:
            next_number = 1
    else:
        next_number = 1
    return f"ISSUE-{next_number:03d}"


def create_issue(data: Dict[str, Any]):
    sb = get_supabase()
    payload = {
        "issue_id": data["issue_id"],
        "category": data["category"],
        "title": data["title"],
        "description": data["description"],
        "location_name": data["location_name"],
        "latitude": _to_float(data.get("latitude")),
        "longitude": _to_float(data.get("longitude")),
        "status": data.get("status", "Pending"),
        "severity": data.get("severity", "Medium"),
        "safety_impact": data.get("safety_impact", "Medium"),
        "priority_score": data.get("priority_score", 0),
        "priority_label": data.get("priority_label", "Low"),
        "report_count": data.get("report_count", 1),
        "representative_complaint_id": data["representative_complaint_id"],
        "created_at": data["created_at"],
        "updated_at": data["updated_at"],
        "admin_notes": data.get("admin_notes"),
        "status_updated_at": data.get("status_updated_at") or data.get("created_at"),
    }
    sb.table("main_issues").insert(payload).execute()
    return data["issue_id"]


def link_complaint_to_issue(issue_id: str, complaint_id: str, relation_type: str = "Primary", complaint_fields: Optional[Dict[str, Any]] = None):
    sb = get_supabase()
    # avoid duplicate link
    existing = sb.table("issue_complaint_links").select("id").eq("issue_id", issue_id).eq("complaint_id", complaint_id).limit(1).execute().data or []
    if not existing:
        sb.table("issue_complaint_links").insert({
            "issue_id": issue_id,
            "complaint_id": complaint_id,
            "relation_type": relation_type,
            "linked_at": _now_iso(),
        }).execute()
    update_data: Dict[str, Any] = {"issue_id": issue_id, "main_issue_id": issue_id}
    if complaint_fields:
        update_data.update(complaint_fields)
    sb.table("complaints").update(update_data).eq("complaint_id", complaint_id).execute()


def get_issue_by_id(issue_id: str) -> Optional[Dict[str, Any]]:
    sb = get_supabase()
    res = sb.table("main_issues").select("*").eq("issue_id", issue_id).limit(1).execute()
    rows = res.data or []
    return rows[0] if rows else None


def get_issue_for_complaint(complaint_id: str) -> Optional[Dict[str, Any]]:
    sb = get_supabase()
    link_res = sb.table("issue_complaint_links").select("issue_id,relation_type,id").eq("complaint_id", complaint_id).execute()
    links = link_res.data or []
    if not links:
        # fallback from complaints.issue_id
        c = get_complaint_by_id(complaint_id)
        if c and c.get("issue_id"):
            issue = get_issue_by_id(c["issue_id"])
            if issue:
                issue["relation_type"] = "Primary"
            return issue
        return None
    # prefer Primary
    links.sort(key=lambda x: (0 if x.get("relation_type") == "Primary" else 1, x.get("id", 0)))
    issue = get_issue_by_id(links[0]["issue_id"])
    if issue:
        issue["relation_type"] = links[0].get("relation_type")
    return issue


def get_all_issues(status: Optional[str] = None) -> List[Dict[str, Any]]:
    sb = get_supabase()
    q = sb.table("main_issues").select("*")
    if status:
        q = q.eq("status", status)
    res = q.order("priority_score", desc=True).order("id", desc=True).execute()
    return res.data or []


def get_open_issues_for_matching() -> List[Dict[str, Any]]:
    sb = get_supabase()
    res = sb.table("main_issues").select("*").neq("status", "Merged").order("id", desc=True).execute()
    issues = res.data or []
    # attach representative_description for ai_engine compatibility
    rep_ids = [i.get("representative_complaint_id") for i in issues if i.get("representative_complaint_id")]
    rep_map = {}
    if rep_ids:
        # fetch in chunks
        for i in range(0, len(rep_ids), 100):
            chunk = rep_ids[i:i+100]
            cres = sb.table("complaints").select("complaint_id,description").in_("complaint_id", chunk).execute()
            for c in (cres.data or []):
                rep_map[c["complaint_id"]] = c.get("description", "")
    for issue in issues:
        rid = issue.get("representative_complaint_id")
        issue["representative_description"] = rep_map.get(rid, issue.get("description", ""))
    return issues


def get_complaints_for_issue(issue_id: str) -> List[Dict[str, Any]]:
    sb = get_supabase()
    links = sb.table("issue_complaint_links").select("*").eq("issue_id", issue_id).order("id").execute().data or []
    out = []
    for link in links:
        c = get_complaint_by_id(link["complaint_id"])
        if c:
            c["relation_type"] = link.get("relation_type")
            c["linked_at"] = link.get("linked_at")
            out.append(c)
    return out


def count_reports_for_issue(issue_id: str) -> int:
    sb = get_supabase()
    res = sb.table("issue_complaint_links").select("id", count="exact").eq("issue_id", issue_id).limit(1).execute()
    return res.count or 0


def update_issue(issue_id: str, **fields):
    if not fields:
        return
    fields["updated_at"] = _now_iso()
    sb = get_supabase()
    sb.table("main_issues").update(fields).eq("issue_id", issue_id).execute()

    # Keep linked citizen complaints in sync with admin-controlled issue fields.
    sync_keys = [k for k in ("severity", "safety_impact", "priority_score", "priority", "main_issue_id") if k in fields]
    if sync_keys:
        links = sb.table("issue_complaint_links").select("complaint_id").eq("issue_id", issue_id).execute().data or []
        ids = [l["complaint_id"] for l in links]
        if ids:
            complaint_payload: Dict[str, Any] = {k: fields[k] for k in sync_keys if k != "main_issue_id"}
            complaint_payload["main_issue_id"] = issue_id
            for i in range(0, len(ids), 100):
                chunk = ids[i:i+100]
                sb.table("complaints").update(complaint_payload).in_("complaint_id", chunk).execute()


def update_issue_priority(issue_id: str, priority_score, priority_label, report_count=None):
    sb = get_supabase()
    payload = {
        "priority_score": priority_score,
        "priority_label": priority_label,
        "updated_at": _now_iso(),
    }
    if report_count is not None:
        payload["report_count"] = report_count
    sb.table("main_issues").update(payload).eq("issue_id", issue_id).execute()


def sync_complaint_priority_for_issue(issue_id: str, priority_label: str):
    """Sync admin-controlled issue fields onto all linked citizen complaints."""
    sb = get_supabase()
    issue = get_issue_by_id(issue_id) or {}
    links = sb.table("issue_complaint_links").select("complaint_id").eq("issue_id", issue_id).execute().data or []
    ids = [l["complaint_id"] for l in links]
    complaint_payload = {
        "main_issue_id": issue_id,
        "severity": issue.get("severity"),
        "safety_impact": issue.get("safety_impact"),
        "priority_score": issue.get("priority_score"),
        "priority": priority_label,
    }
    for i in range(0, len(ids), 100):
        chunk = ids[i:i+100]
        sb.table("complaints").update(complaint_payload).in_("complaint_id", chunk).execute()


def log_status_update(issue_id, new_status, old_status=None, updated_by="admin", note=None, complaint_id=None):
    sb = get_supabase()
    sb.table("issue_updates").insert({
        "issue_id": issue_id,
        "complaint_id": complaint_id,
        "old_status": old_status,
        "new_status": new_status,
        "note": note,
        "updated_by": updated_by,
        "updated_at": _now_iso(),
    }).execute()


def get_latest_status_update_for_issue(issue_id):
    sb = get_supabase()
    res = sb.table("issue_updates").select("*").eq("issue_id", issue_id).order("id", desc=True).limit(1).execute()
    rows = res.data or []
    return rows[0] if rows else None


def update_issue_status(issue_id, new_status, updated_by="admin", note=None):
    issue = get_issue_by_id(issue_id)
    if not issue:
        return False
    old_status = issue.get("status")
    now = _now_iso()
    sb = get_supabase()
    sb.table("main_issues").update({
        "status": new_status,
        "status_updated_at": now,
        "updated_at": now,
    }).eq("issue_id", issue_id).execute()

    links = sb.table("issue_complaint_links").select("complaint_id").eq("issue_id", issue_id).execute().data or []
    ids = [l["complaint_id"] for l in links]
    for i in range(0, len(ids), 100):
        chunk = ids[i:i+100]
        sb.table("complaints").update({
            "status": new_status,
            "status_updated_at": now,
            "latest_update_note": note or f"Status updated to {new_status}",
        }).in_("complaint_id", chunk).execute()

    log_status_update(issue_id=issue_id, new_status=new_status, old_status=old_status, updated_by=updated_by, note=note)
    return True


# =========================
# DUPLICATE MATCHES
# =========================

def save_duplicate_suggestion(data):
    sb = get_supabase()
    existing = (
        sb.table("duplicate_matches").select("id")
        .eq("source_complaint_id", data["source_complaint_id"])
        .eq("target_issue_id", data["target_issue_id"])
        .eq("status", "Pending")
        .limit(1).execute().data or []
    )
    if existing:
        return existing[0]["id"]
    payload = {
        "source_complaint_id": data["source_complaint_id"],
        "source_issue_id": data["source_issue_id"],
        "target_issue_id": data["target_issue_id"],
        "category_score": data["category_score"],
        "location_score": data["location_score"],
        "description_score": data["description_score"],
        "distance_meters": data.get("distance_meters"),
        "combined_score": data["combined_score"],
        "classification": data["classification"],
        "status": "Pending",
        "created_at": data["created_at"],
    }
    res = sb.table("duplicate_matches").insert(payload).execute()
    rows = res.data or []
    return rows[0]["id"] if rows else None


def _decorate_suggestions(rows):
    sb = get_supabase()
    out = []
    for r in rows or []:
        item = dict(r)
        src = get_complaint_by_id(item.get("source_complaint_id"))
        tgt = get_issue_by_id(item.get("target_issue_id"))
        item["source_category"] = (src or {}).get("category")
        item["source_description"] = (src or {}).get("description")
        item["source_location"] = (src or {}).get("location_name")
        item["target_title"] = (tgt or {}).get("title")
        item["target_category"] = (tgt or {}).get("category")
        item["target_location"] = (tgt or {}).get("location_name")
        item["target_report_count"] = (tgt or {}).get("report_count", 0)
        links = sb.table("issue_complaint_links").select("complaint_id").eq("issue_id", item.get("target_issue_id")).execute().data or []
        ids = [l["complaint_id"] for l in links]
        item["related_complaint_ids"] = ", ".join(ids)
        item["related_complaint_ids_list"] = ids
        out.append(item)
    # sort: pending first, then score desc
    out.sort(key=lambda x: (0 if x.get("status") == "Pending" else 1, -(float(x.get("combined_score") or 0)), -(x.get("id") or 0)))
    return out


def get_duplicate_suggestions(status=None):
    sb = get_supabase()
    q = sb.table("duplicate_matches").select("*")
    if status:
        q = q.eq("status", status)
    res = q.order("id", desc=True).execute()
    return _decorate_suggestions(res.data or [])


def get_suggestions_for_complaint(complaint_id):
    sb = get_supabase()
    res = sb.table("duplicate_matches").select("*").eq("source_complaint_id", complaint_id).order("combined_score", desc=True).order("id", desc=True).execute()
    rows = []
    for r in (res.data or []):
        item = dict(r)
        tgt = get_issue_by_id(item.get("target_issue_id"))
        item["target_location"] = (tgt or {}).get("location_name")
        item["target_title"] = (tgt or {}).get("title")
        rows.append(item)
    return rows


def get_duplicate_suggestion_by_id(suggestion_id):
    sb = get_supabase()
    res = sb.table("duplicate_matches").select("*").eq("id", suggestion_id).limit(1).execute()
    rows = res.data or []
    return rows[0] if rows else None


def set_duplicate_suggestion_status(suggestion_id, status):
    sb = get_supabase()
    sb.table("duplicate_matches").update({"status": status, "reviewed_at": _now_iso()}).eq("id", suggestion_id).execute()


def mark_issue_merged(source_issue_id, target_issue_id):
    sb = get_supabase()
    now = _now_iso()
    sb.table("main_issues").update({
        "status": "Merged",
        "title": f"Merged into {target_issue_id}",
        "updated_at": now,
        "status_updated_at": now,
    }).eq("issue_id", source_issue_id).execute()


def transfer_issue_complaints(source_issue_id, target_issue_id):
    sb = get_supabase()
    links = sb.table("issue_complaint_links").select("complaint_id,relation_type").eq("issue_id", source_issue_id).execute().data or []
    for link in links:
        complaint_id = link["complaint_id"]
        existing = sb.table("issue_complaint_links").select("id").eq("issue_id", target_issue_id).eq("complaint_id", complaint_id).limit(1).execute().data or []
        if not existing:
            sb.table("issue_complaint_links").insert({
                "issue_id": target_issue_id,
                "complaint_id": complaint_id,
                "relation_type": "Confirmed Duplicate",
                "linked_at": _now_iso(),
            }).execute()
        sb.table("complaints").update({"issue_id": target_issue_id, "main_issue_id": target_issue_id}).eq("complaint_id", complaint_id).execute()
    sb.table("issue_complaint_links").delete().eq("issue_id", source_issue_id).execute()


def get_issue_with_details(issue_id):
    issue = get_issue_by_id(issue_id)
    if not issue:
        return None
    issue["complaints"] = get_complaints_for_issue(issue_id)
    issue["report_count_actual"] = len(issue["complaints"])
    sb = get_supabase()
    sug = sb.table("duplicate_matches").select("*").eq("target_issue_id", issue_id).order("id", desc=True).execute().data or []
    decorated = []
    for s in sug:
        item = dict(s)
        src = get_complaint_by_id(item.get("source_complaint_id"))
        item["source_description"] = (src or {}).get("description")
        item["source_location"] = (src or {}).get("location_name")
        decorated.append(item)
    decorated.sort(key=lambda x: (0 if x.get("status") == "Pending" else 1, -(float(x.get("combined_score") or 0))))
    issue["suggestions"] = decorated
    issue["latest_update"] = get_latest_status_update_for_issue(issue_id)
    photos = []
    for c in issue["complaints"]:
        for img in get_images_for_complaint(c["complaint_id"]):
            photos.append({"complaint_id": c["complaint_id"], "filename": img.get("filename"), "url": img.get("url"), "path": img.get("path")})
    issue["photos"] = photos
    return issue


def get_all_issues_with_counts():
    sb = get_supabase()
    issues = sb.table("main_issues").select("*").order("priority_score", desc=True).order("id", desc=True).execute().data or []
    # count links per issue
    links = sb.table("issue_complaint_links").select("issue_id").execute().data or []
    counts = {}
    for l in links:
        counts[l["issue_id"]] = counts.get(l["issue_id"], 0) + 1
    for issue in issues:
        issue["linked_reports"] = counts.get(issue["issue_id"], 0)
    issues.sort(key=lambda i: (1 if i.get("status") == "Merged" else 0, -(float(i.get("priority_score") or 0)), -(i.get("id") or 0)))
    return issues


# =========================
# ADMIN / DASHBOARD
# =========================

def get_dashboard_stats():
    sb = get_supabase()
    def count(table, *filters, in_=None, neq=None):
        q = sb.table(table).select("id", count="exact").limit(1)
        for col, val in filters:
            q = q.eq(col, val)
        if in_:
            q = q.in_(in_[0], in_[1])
        if neq:
            q = q.neq(neq[0], neq[1])
        return q.execute().count or 0

    return {
        "total_complaints": count("complaints"),
        "total_issues": count("main_issues", neq=("status", "Merged")),
        "pending_complaints": count("complaints", ("status", "Pending")),
        "in_progress": count("main_issues", ("status", "In Progress")),
        "resolved_issues": count("main_issues", ("status", "Resolved")),
        "critical_issues": count("main_issues", ("priority_label", "Critical"), neq=("status", "Merged")),
        "duplicate_reports": count("duplicate_matches", ("status", "Pending")),
    }


def get_all_complaints_admin(filters=None, sort_by="created_at", sort_dir="desc"):
    filters = filters or {}
    sb = get_supabase()
    res = sb.table("complaints").select("*").order("id", desc=True).limit(1000).execute()
    complaints = [_normalize_complaint(r) for r in (res.data or [])]

    # attach issue priority + first image
    issues = {i["issue_id"]: i for i in (sb.table("main_issues").select("issue_id,priority_score,priority_label").execute().data or [])}
    for c in complaints:
        issue = issues.get(c.get("issue_id"))
        c["issue_priority_score"] = (issue or {}).get("priority_score")
        c["issue_priority_label"] = (issue or {}).get("priority_label")
        imgs = c.get("image_paths") or []
        c["first_image"] = imgs[0] if imgs else None
        c["first_image_url"] = get_signed_image_url(imgs[0]) if imgs else None

    # filters
    q = (filters.get("q") or "").strip().lower()
    if q:
        complaints = [c for c in complaints if q in " ".join([
            str(c.get("complaint_id","")), str(c.get("citizen_name","")), str(c.get("category","")),
            str(c.get("location_name","")), str(c.get("description",""))
        ]).lower()]
    if filters.get("category"):
        complaints = [c for c in complaints if c.get("category") == filters["category"]]
    if filters.get("status"):
        complaints = [c for c in complaints if c.get("status") == filters["status"]]
    if filters.get("priority"):
        p = filters["priority"]
        complaints = [c for c in complaints if c.get("issue_priority_label") == p or c.get("priority") == p]
    if filters.get("location"):
        loc = filters["location"].strip().lower()
        complaints = [c for c in complaints if loc in str(c.get("location_name","")).lower()]

    reverse = str(sort_dir).lower() != "asc"
    key_map = {
        "created_at": lambda c: c.get("created_at") or "",
        "complaint_id": lambda c: c.get("complaint_id") or "",
        "citizen_name": lambda c: (c.get("citizen_name") or "").lower(),
        "category": lambda c: c.get("category") or "",
        "location_name": lambda c: (c.get("location_name") or "").lower(),
        "status": lambda c: c.get("status") or "",
        "priority": lambda c: float(c.get("issue_priority_score") or 0),
    }
    complaints.sort(key=key_map.get(sort_by, key_map["created_at"]), reverse=reverse)
    return complaints


def get_filter_options():
    sb = get_supabase()
    rows = sb.table("complaints").select("category,location_name").limit(2000).execute().data or []
    categories = sorted({r.get("category") for r in rows if r.get("category")})
    locations = sorted({r.get("location_name") for r in rows if r.get("location_name")})
    return {"categories": categories, "locations": locations}


def get_analytics_data():
    sb = get_supabase()
    complaints = sb.table("complaints").select("category,created_at,status").limit(5000).execute().data or []
    issues = sb.table("main_issues").select("status,priority_label").neq("status", "Merged").limit(5000).execute().data or []
    dups = sb.table("duplicate_matches").select("status").limit(5000).execute().data or []

    def group_count(rows, key):
        out = {}
        for r in rows:
            k = r.get(key) or "Unknown"
            out[k] = out.get(k, 0) + 1
        return [{"category": k, "count": v} if key=="category" else {"status": k, "count": v} if key=="status" else {"priority_label": k, "count": v} for k,v in sorted(out.items(), key=lambda x: (-x[1], x[0]))]

    by_category = group_count(complaints, "category")
    # normalize status/priority keys
    status_counts = {}
    for r in issues:
        k = r.get("status") or "Unknown"; status_counts[k] = status_counts.get(k, 0) + 1
    by_status = [{"status": k, "count": v} for k, v in status_counts.items()]
    pr_counts = {}
    for r in issues:
        k = r.get("priority_label") or "Unknown"; pr_counts[k] = pr_counts.get(k, 0) + 1
    by_priority = [{"priority_label": k, "count": v} for k, v in pr_counts.items()]
    day_counts = {}
    for r in complaints:
        day = str(r.get("created_at") or "")[:10]
        if day:
            day_counts[day] = day_counts.get(day, 0) + 1
    by_day = [{"day": k, "count": day_counts[k]} for k in sorted(day_counts.keys())][-30:]
    dup_counts = {}
    for r in dups:
        k = r.get("status") or "Unknown"; dup_counts[k] = dup_counts.get(k, 0) + 1
    duplicate_stats = [{"status": k, "count": v} for k, v in dup_counts.items()]
    return {"by_category": by_category, "by_status": by_status, "by_priority": by_priority, "by_day": by_day, "duplicate_stats": duplicate_stats}


def get_map_issues():
    sb = get_supabase()
    res = sb.table("main_issues").select("issue_id,category,location_name,latitude,longitude,status,priority_label,priority_score,report_count").neq("status", "Merged").order("priority_score", desc=True).execute()
    return res.data or []


# =========================
# DEMO DATA (SAFE INSERT)
# =========================

DEMO_COMPLAINT_PREFIX = "DEMO-CF-"
DEMO_MARKER_COMPLAINT_ID = "DEMO-CF-MARKER"


def demo_data_exists():
    sb = get_supabase()
    res = sb.table("complaints").select("complaint_id").eq("complaint_id", DEMO_MARKER_COMPLAINT_ID).limit(1).execute()
    return bool(res.data)


def load_hackathon_demo_data(demo_image_storage_path=""):
    """Insert labelled hackathon demo dataset into Supabase (no overwrite, no duplicates)."""
    if demo_data_exists():
        return {"inserted": False, "reason": "already_exists"}

    sb = get_supabase()
    now = datetime.now(timezone.utc)

    def ts(days_ago=0, minutes=0):
        return (now - timedelta(days=days_ago, minutes=minutes)).isoformat()

    def ins_complaint(data):
        sb.table("complaints").insert(data).execute()

    def ins_issue(data):
        sb.table("main_issues").insert(data).execute()

    def ins_link(issue_id, complaint_id, relation_type, linked_at):
        sb.table("issue_complaint_links").insert({
            "issue_id": issue_id,
            "complaint_id": complaint_id,
            "relation_type": relation_type,
            "linked_at": linked_at,
        }).execute()
        sb.table("complaints").update({"issue_id": issue_id}).eq("complaint_id", complaint_id).execute()

    def ins_suggestion(data):
        sb.table("duplicate_matches").insert(data).execute()

    image_paths = [demo_image_storage_path] if demo_image_storage_path else []

    ins_complaint({
        "complaint_id": DEMO_MARKER_COMPLAINT_ID,
        "citizen_name": "Demo Marker (System)",
        "mobile_number": "",
        "category": "Other",
        "description": "Marker row used to prevent duplicate insertion of the CivicFix AI hackathon demo dataset.",
        "location_name": "Demo / System",
        "latitude": None,
        "longitude": None,
        "status": "Pending",
        "priority": "Normal",
        "created_at": ts(days_ago=0, minutes=1),
        "issue_id": None,
        "status_updated_at": ts(days_ago=0, minutes=1),
        "latest_update_note": "Demo dataset marker (not a real civic complaint).",
        "image_paths": [],
    })

    issue_a = "ISSUE-DEMO-001"
    a_created = ts(days_ago=10, minutes=30)
    a_complaints = [
        ("DEMO-CF-001","Ravi Kumar","9876500001","Large pothole near the bus stop causing traffic and risk to two-wheelers.",17.91330,77.53000,"Primary"),
        ("DEMO-CF-002","Asha Patil","9876500002","Deep pothole on Main Road by the bus stand. Bikes are skidding.",17.91335,77.53005,"Confirmed Duplicate"),
        ("DEMO-CF-003","Imran Shaikh","9876500003","Big road hole near bus stop on Main Road, needs urgent repair.",17.91328,77.53002,"Confirmed Duplicate"),
        ("DEMO-CF-004","Meena Rao","9876500004","Huge pothole close to the Main Road bus stand. Dangerous at night.",17.91332,77.53008,"Confirmed Duplicate"),
        ("DEMO-CF-005","Suresh Naik","9876500005","Road damaged with a deep pothole near the bus stop (Main Road).",17.91331,77.52996,"Confirmed Duplicate"),
    ]
    for idx,(cid,name,mob,desc,lat,lon,rel) in enumerate(a_complaints):
        ins_complaint({
            "complaint_id": cid, "citizen_name": name, "mobile_number": mob, "category": "Pothole",
            "description": desc + " [DEMO SAMPLE - not real civic evidence]",
            "location_name": "Main Road, Bidar", "latitude": lat, "longitude": lon,
            "status": "Pending", "priority": "Critical", "created_at": ts(days_ago=10, minutes=25-idx),
            "issue_id": None, "status_updated_at": ts(days_ago=10, minutes=25-idx),
            "latest_update_note": "Demo complaint submitted (sample data for hackathon demo).",
            "image_paths": list(image_paths),
        })
    ins_issue({
        "issue_id": issue_a, "category": "Pothole", "title": "Pothole issue at Main Road, Bidar",
        "description": "Large pothole near the bus stop causing traffic and safety risk. [DEMO SAMPLE]",
        "location_name": "Main Road, Bidar", "latitude": 17.91331, "longitude": 77.53002,
        "status": "Pending", "severity": "Critical", "safety_impact": "Critical",
        "priority_score": 0, "priority_label": "Critical", "report_count": 5,
        "representative_complaint_id": "DEMO-CF-001", "created_at": a_created, "updated_at": ts(days_ago=0, minutes=5),
        "admin_notes": "Demo dataset: multiple citizen reports for same pothole. Review duplicates to show AI grouping.", "status_updated_at": a_created,
    })
    for idx,(cid,name,mob,desc,lat,lon,rel) in enumerate(a_complaints):
        ins_link(issue_a, cid, rel, ts(days_ago=10, minutes=20-idx))
    for src, cat_s, loc_s, desc_s, dist, comb, cls in [
        ("DEMO-CF-002",100,99.2,78.5,12.0,90.4,"Strong Potential Duplicate"),
        ("DEMO-CF-003",100,99.4,74.1,9.0,88.9,"Strong Potential Duplicate"),
        ("DEMO-CF-004",100,98.8,76.0,15.0,89.0,"Strong Potential Duplicate"),
        ("DEMO-CF-005",100,99.6,72.3,8.0,88.2,"Strong Potential Duplicate"),
    ]:
        ins_suggestion({
            "source_complaint_id": src, "source_issue_id": issue_a, "target_issue_id": issue_a,
            "category_score": cat_s, "location_score": loc_s, "description_score": desc_s,
            "distance_meters": dist, "combined_score": comb, "classification": cls,
            "status": "Confirmed", "created_at": ts(days_ago=9, minutes=10), "reviewed_at": ts(days_ago=9, minutes=5),
        })

    issue_b = "ISSUE-DEMO-002"
    b_created = ts(days_ago=3, minutes=40)
    b_complaints = [
        ("DEMO-CF-006","Priya Singh","9876500006","Garbage accumulation near public area causing bad smell.",17.91510,77.52850,"Primary"),
        ("DEMO-CF-007","Kiran Das","9876500007","Pile of garbage not cleared near public area on College Road.",17.91515,77.52855,"Confirmed Duplicate"),
    ]
    for idx,(cid,name,mob,desc,lat,lon,rel) in enumerate(b_complaints):
        ins_complaint({
            "complaint_id": cid, "citizen_name": name, "mobile_number": mob, "category": "Garbage",
            "description": desc + " [DEMO SAMPLE - not real civic evidence]",
            "location_name": "College Road, Bidar", "latitude": lat, "longitude": lon,
            "status": "Pending", "priority": "Medium", "created_at": ts(days_ago=3, minutes=30-idx),
            "issue_id": None, "status_updated_at": ts(days_ago=3, minutes=30-idx),
            "latest_update_note": "Demo complaint submitted (sample data for hackathon demo).",
            "image_paths": list(image_paths),
        })
    ins_issue({
        "issue_id": issue_b, "category": "Garbage", "title": "Garbage issue at College Road, Bidar",
        "description": "Garbage accumulation near public area. [DEMO SAMPLE]",
        "location_name": "College Road, Bidar", "latitude": 17.91512, "longitude": 77.52852,
        "status": "Pending", "severity": "Medium", "safety_impact": "Medium",
        "priority_score": 0, "priority_label": "Medium", "report_count": 2,
        "representative_complaint_id": "DEMO-CF-006", "created_at": b_created, "updated_at": ts(days_ago=0, minutes=6),
        "admin_notes": "Demo dataset: garbage accumulation sample issue.", "status_updated_at": b_created,
    })
    for idx,(cid,name,mob,desc,lat,lon,rel) in enumerate(b_complaints):
        ins_link(issue_b, cid, rel, ts(days_ago=3, minutes=20-idx))

    issue_c = "ISSUE-DEMO-003"
    c_created = ts(days_ago=5, minutes=50)
    c_complaints = [
        ("DEMO-CF-008","Arun Patil","9876500008","Streetlight not working, area is dark and unsafe at night.",17.91420,77.53120,"Primary"),
        ("DEMO-CF-009","Neha Kulkarni","9876500009","Street light pole not functioning on Market Road.",17.91425,77.53118,"Confirmed Duplicate"),
        ("DEMO-CF-010","Vijay More","9876500010","No streetlight near Market Road junction, difficult to walk after sunset.",17.91418,77.53125,"Confirmed Duplicate"),
    ]
    for idx,(cid,name,mob,desc,lat,lon,rel) in enumerate(c_complaints):
        ins_complaint({
            "complaint_id": cid, "citizen_name": name, "mobile_number": mob, "category": "Streetlight",
            "description": desc + " [DEMO SAMPLE - not real civic evidence]",
            "location_name": "Market Road, Bidar", "latitude": lat, "longitude": lon,
            "status": "Pending", "priority": "High", "created_at": ts(days_ago=5, minutes=40-idx),
            "issue_id": None, "status_updated_at": ts(days_ago=5, minutes=40-idx),
            "latest_update_note": "Demo complaint submitted (sample data for hackathon demo).",
            "image_paths": list(image_paths),
        })
    ins_issue({
        "issue_id": issue_c, "category": "Streetlight", "title": "Streetlight issue at Market Road, Bidar",
        "description": "Streetlight not working, causing safety concern at night. [DEMO SAMPLE]",
        "location_name": "Market Road, Bidar", "latitude": 17.91421, "longitude": 77.53121,
        "status": "Pending", "severity": "High", "safety_impact": "High",
        "priority_score": 0, "priority_label": "High", "report_count": 3,
        "representative_complaint_id": "DEMO-CF-008", "created_at": c_created, "updated_at": ts(days_ago=0, minutes=7),
        "admin_notes": "Demo dataset: streetlight issue sample.", "status_updated_at": c_created,
    })
    for idx,(cid,name,mob,desc,lat,lon,rel) in enumerate(c_complaints):
        ins_link(issue_c, cid, rel, ts(days_ago=5, minutes=30-idx))

    issue_a_pending = "ISSUE-DEMO-004"
    pending_cid = "DEMO-CF-011"
    pending_created = ts(days_ago=1, minutes=20)
    ins_complaint({
        "complaint_id": pending_cid, "citizen_name": "Demo Citizen (Pending Match)", "mobile_number": "9876500011",
        "category": "Pothole",
        "description": "There is a dangerous pothole near the bus stop on Main Road, Bidar. Vehicles are getting damaged. [DEMO SAMPLE - not real civic evidence]",
        "location_name": "Main Road Bus Stop, Bidar", "latitude": 17.91329, "longitude": 77.53004,
        "status": "Pending", "priority": "High", "created_at": pending_created,
        "issue_id": None, "status_updated_at": pending_created,
        "latest_update_note": "Demo complaint submitted (sample data for duplicate-detection demo).",
        "image_paths": list(image_paths),
    })
    ins_issue({
        "issue_id": issue_a_pending, "category": "Pothole", "title": "Pothole issue at Main Road Bus Stop, Bidar",
        "description": "Dangerous pothole near bus stop on Main Road. [DEMO SAMPLE - pending duplicate review]",
        "location_name": "Main Road Bus Stop, Bidar", "latitude": 17.91329, "longitude": 77.53004,
        "status": "Pending", "severity": "High", "safety_impact": "High",
        "priority_score": 0, "priority_label": "High", "report_count": 1,
        "representative_complaint_id": pending_cid, "created_at": pending_created, "updated_at": ts(days_ago=0, minutes=8),
        "admin_notes": "Demo dataset: pending duplicate candidate. Confirm in Duplicate Detection to merge into ISSUE-DEMO-001.", "status_updated_at": pending_created,
    })
    ins_link(issue_a_pending, pending_cid, "Primary", ts(days_ago=1, minutes=18))
    ins_suggestion({
        "source_complaint_id": pending_cid, "source_issue_id": issue_a_pending, "target_issue_id": issue_a,
        "category_score": 100.0, "location_score": 99.5, "description_score": 82.0,
        "distance_meters": 7.5, "combined_score": 91.2, "classification": "Strong Potential Duplicate",
        "status": "Pending", "created_at": ts(days_ago=1, minutes=15),
    })

    return {"inserted": True, "issues": [issue_a, issue_b, issue_c, issue_a_pending], "complaints": 11, "marker": DEMO_MARKER_COMPLAINT_ID}

import os
import uuid
from datetime import datetime, timezone
from functools import wraps

from dotenv import load_dotenv
from flask import (
    Flask,
    flash,
    redirect,
    render_template,
    request,
    session,
    url_for,
)
from werkzeug.utils import secure_filename

from ai_engine import find_duplicate_candidates, get_thresholds
from database import (
    append_complaint_images,
    count_reports_for_issue,
    create_complaint,
    create_issue,
    demo_data_exists,
    generate_complaint_id,
    generate_issue_id,
    get_all_complaints_admin,
    get_all_issues_with_counts,
    get_analytics_data,
    get_complaint_by_id,
    get_dashboard_stats,
    get_duplicate_suggestion_by_id,
    get_duplicate_suggestions,
    get_filter_options,
    get_images_for_complaint,
    get_issue_by_id,
    get_issue_for_complaint,
    get_issue_with_details,
    get_map_issues,
    get_open_issues_for_matching,
    get_stats,
    get_suggestions_for_complaint,
    init_db,
    link_complaint_to_issue,
    load_hackathon_demo_data,
    mark_issue_merged,
    save_duplicate_suggestion,
    set_duplicate_suggestion_status,
    sync_complaint_priority_for_issue,
    transfer_issue_complaints,
    update_issue,
    update_issue_priority,
    update_issue_status,
    upload_complaint_image,
    verify_user,
)
from priority_engine import calculate_priority_score, get_default_safety_label

load_dotenv()

# Basic app setup
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ALLOWED_EXTENSIONS = {"jpg", "jpeg", "png", "webp"}
MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_IMAGES = 5
ALLOWED_STATUSES = {"Pending", "In Progress", "Resolved"}
ALLOWED_SEVERITIES = {"Low", "Medium", "High", "Critical"}
ALLOWED_SAFETY = {"Low", "Medium", "High", "Critical"}
ALLOWED_CATEGORIES = {
    "Pothole",
    "Garbage",
    "Streetlight",
    "Drainage",
    "Water Leakage",
    "Public Infrastructure",
    "Other",
}

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = MAX_IMAGES * MAX_FILE_SIZE_BYTES + (2 * 1024 * 1024)
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.secret_key = os.environ.get("SECRET_KEY") or os.environ.get("CIVICFIX_SECRET_KEY", "civicfix-dev-secret-key")


@app.template_filter("dt")
def format_datetime(value):
    """Render ISO timestamps as a readable local date/time."""
    if not value:
        return "—"
    try:
        text = str(value).strip().replace("Z", "+00:00")
        parsed = datetime.fromisoformat(text)
        if parsed.tzinfo is not None:
            parsed = parsed.astimezone()
        return parsed.strftime("%d %b %Y, %I:%M %p")
    except Exception:
        return value

# Debug mode is disabled by default; enable locally with FLASK_DEBUG=1 in .env
DEBUG = os.environ.get("FLASK_DEBUG", "0").strip().lower() in {"1", "true", "yes", "on"}

# Initialize Supabase-backed storage/database on startup.
# Keep this non-fatal so a transient Supabase/network issue does not take the
# whole application down at import time (important on serverless platforms).
try:
    init_db()
except Exception:
    app.logger.exception(
        "Database initialization failed at startup. Continuing to load the app; "
        "verify SUPABASE_URL, SUPABASE_KEY, and that supabase_schema.sql has been applied."
    )


def admin_required(view_func):
    """Protect admin routes with session-based auth."""
    @wraps(view_func)
    def wrapped(*args, **kwargs):
        if not session.get("admin_logged_in"):
            flash("Please log in as admin to access this page.", "warning")
            return redirect(url_for("admin_dashboard", next=request.path))
        return view_func(*args, **kwargs)
    return wrapped


def allowed_file(filename):
    """Check if the file has an allowed image extension."""
    return "." in filename and filename.rsplit(".", 1)[1].lower() in ALLOWED_EXTENSIONS


def file_size_is_ok(file_storage):
    """Check file size by seeking to the end of the stream."""
    file_storage.stream.seek(0, os.SEEK_END)
    size = file_storage.stream.tell()
    file_storage.stream.seek(0)
    return size <= MAX_FILE_SIZE_BYTES


def upload_images_to_supabase(files, complaint_id):
    """Validate and upload images to Supabase Storage. Returns list of storage paths."""
    uploaded_paths = []
    for file in files:
        original_name = secure_filename(file.filename or "")
        ext = original_name.rsplit(".", 1)[1].lower() if "." in original_name else ""
        unique_name = f"{complaint_id}_{uuid.uuid4().hex[:10]}.{ext}"
        storage_path = f"complaints/{complaint_id}/{unique_name}"
        file_bytes = file.read()
        if not file_bytes:
            continue
        content_type = file.mimetype or "application/octet-stream"
        upload_complaint_image(file_bytes=file_bytes, storage_path=storage_path, content_type=content_type)
        uploaded_paths.append(storage_path)
    return uploaded_paths


def recalculate_issue_priority(issue_id):
    """Recalculate and persist priority score for an issue using real DB values."""
    issue = get_issue_by_id(issue_id)
    if not issue:
        return None
    if issue.get("status") == "Merged":
        return issue

    report_count = count_reports_for_issue(issue_id)
    result = calculate_priority_score(
        severity=issue.get("severity", "Medium"),
        report_count=report_count,
        created_at=issue.get("created_at"),
        status=issue.get("status", "Pending"),
        category=issue.get("category", "Other"),
        safety_impact=issue.get("safety_impact"),
    )

    update_issue_priority(
        issue_id=issue_id,
        priority_score=result["priority_score"],
        priority_label=result["priority_label"],
        report_count=report_count,
    )
    sync_complaint_priority_for_issue(issue_id, result["priority_label"])
    return result


def recalculate_all_open_issue_priorities():
    """Used for demo/admin refresh (duration changes affect score)."""
    issues = get_open_issues_for_matching()
    for issue in issues:
        recalculate_issue_priority(issue["issue_id"])


def create_issue_for_complaint(complaint_data):
    """Create a main issue record for a complaint and link it."""
    issue_id = generate_issue_id()
    now = complaint_data["created_at"]
    severity = "Medium"
    safety_impact = get_default_safety_label(complaint_data["category"])
    title = f"{complaint_data['category']} issue at {complaint_data['location_name']}"

    issue_data = {
        "issue_id": issue_id,
        "category": complaint_data["category"],
        "title": title,
        "description": complaint_data["description"],
        "location_name": complaint_data["location_name"],
        "latitude": complaint_data.get("latitude"),
        "longitude": complaint_data.get("longitude"),
        "status": "Pending",
        "severity": severity,
        "safety_impact": safety_impact,
        "priority_score": 0,
        "priority_label": "Low",
        "report_count": 1,
        "representative_complaint_id": complaint_data["complaint_id"],
        "created_at": now,
        "updated_at": now,
        "status_updated_at": now,
        "admin_notes": "",
    }
    create_issue(issue_data)
    link_complaint_to_issue(
        issue_id,
        complaint_data["complaint_id"],
        relation_type="Primary",
        complaint_fields={
            "severity": severity,
            "safety_impact": safety_impact,
        },
    )
    recalculate_issue_priority(issue_id)
    return issue_id


def detect_and_store_duplicates(new_complaint, source_issue_id):
    """Compare the new complaint against existing issues and store suggestions."""
    existing_issues = get_open_issues_for_matching()
    existing_issues = [i for i in existing_issues if i.get("issue_id") != source_issue_id]
    candidates = find_duplicate_candidates(new_complaint, existing_issues)
    saved = []
    for candidate in candidates:
        suggestion_data = {
            "source_complaint_id": new_complaint["complaint_id"],
            "source_issue_id": source_issue_id,
            "target_issue_id": candidate["target_issue_id"],
            "category_score": candidate["category_score"],
            "location_score": candidate["location_score"],
            "description_score": candidate["description_score"],
            "distance_meters": candidate.get("distance_meters"),
            "combined_score": candidate["combined_score"],
            "classification": candidate["classification"],
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        suggestion_id = save_duplicate_suggestion(suggestion_data)
        candidate["suggestion_id"] = suggestion_id
        saved.append(candidate)
    return saved


# -------------------- PUBLIC ROUTES --------------------

@app.route("/")
def home():
    stats = get_stats()
    return render_template("index.html", stats=stats, active_page="home")


@app.route("/report", methods=["GET", "POST"])
def report():
    """Show the report form and handle complaint submission."""
    if request.method == "POST":
        citizen_name = request.form.get("citizen_name", "").strip()
        mobile_number = request.form.get("mobile_number", "").strip()
        category = request.form.get("category", "").strip()
        description = request.form.get("description", "").strip()
        location_name = request.form.get("location_name", "").strip()
        latitude = request.form.get("latitude", "").strip()
        longitude = request.form.get("longitude", "").strip()

        errors = []
        if not citizen_name:
            errors.append("Citizen name is required.")
        elif len(citizen_name) > 80:
            errors.append("Citizen name is too long (max 80 characters).")

        if mobile_number and (not mobile_number.isdigit() or len(mobile_number) != 10):
            errors.append("Mobile number must be a 10-digit number (or leave it blank).")

        if not category:
            errors.append("Please select an issue category.")
        elif category not in ALLOWED_CATEGORIES:
            errors.append("Invalid issue category selected.")

        if not description:
            errors.append("Issue description is required.")
        elif len(description) < 10:
            errors.append("Please provide a slightly more detailed description (at least 10 characters).")
        elif len(description) > 1000:
            errors.append("Description is too long (max 1000 characters).")

        if not location_name:
            errors.append("Location/area name is required.")
        elif len(location_name) > 120:
            errors.append("Location name is too long (max 120 characters).")

        lat_value = None
        lon_value = None
        if latitude:
            try:
                lat_value = float(latitude)
            except ValueError:
                errors.append("Latitude must be a valid number.")
        if longitude:
            try:
                lon_value = float(longitude)
            except ValueError:
                errors.append("Longitude must be a valid number.")

        files = request.files.getlist("photos")
        files = [f for f in files if f and f.filename]
        if len(files) > MAX_IMAGES:
            errors.append(f"You can upload a maximum of {MAX_IMAGES} images.")

        valid_files = []
        for file in files:
            if not allowed_file(file.filename):
                errors.append(f"'{file.filename}' is not allowed. Use JPG, JPEG, PNG, or WEBP.")
                continue
            if not file_size_is_ok(file):
                errors.append(f"'{file.filename}' is larger than 5 MB.")
                continue
            valid_files.append(file)

        if errors:
            return render_template("report.html", errors=errors, form_data=request.form, active_page="report")

        complaint_id = generate_complaint_id()
        created_at = datetime.now(timezone.utc).isoformat()
        complaint_data = {
            "complaint_id": complaint_id,
            "citizen_name": citizen_name,
            "mobile_number": mobile_number,
            "category": category,
            "description": description,
            "location_name": location_name,
            "latitude": lat_value,
            "longitude": lon_value,
            "status": "Pending",
            "priority": "Normal",
            "created_at": created_at,
            "status_updated_at": created_at,
            "latest_update_note": "Complaint submitted and awaiting review.",
        }
        create_complaint(complaint_data)

        try:
            uploaded_paths = upload_images_to_supabase(valid_files, complaint_id)
            append_complaint_images(complaint_id, uploaded_paths)
        except Exception:
            app.logger.exception("Image upload failed for complaint %s", complaint_id)
            # Complaint is already saved; show a clear message on success page context.
            flash("Complaint was saved, but one or more images could not be uploaded to Supabase Storage. Please check your Storage bucket/policies.", "warning")

        # Part 2: create issue + detect duplicates (keeps complaint safe even if AI fails)
        try:
            issue_id = create_issue_for_complaint(complaint_data)
            detect_and_store_duplicates(complaint_data, issue_id)
        except Exception:
            app.logger.exception("AI processing failed for complaint %s", complaint_id)

        return redirect(url_for("success", complaint_id=complaint_id))

    return render_template("report.html", errors=[], form_data={}, active_page="report")


@app.route("/success/<complaint_id>")
def success(complaint_id):
    complaint = get_complaint_by_id(complaint_id)
    if not complaint:
        flash("Complaint not found.", "error")
        return redirect(url_for("home"))

    images = get_images_for_complaint(complaint_id)
    issue = get_issue_for_complaint(complaint_id)
    suggestions = get_suggestions_for_complaint(complaint_id)
    priority_result = None
    if issue:
        priority_result = recalculate_issue_priority(issue["issue_id"])
        issue = get_issue_for_complaint(complaint_id)

    return render_template(
        "success.html",
        complaint=complaint,
        images=images,
        issue=issue,
        suggestions=suggestions,
        priority_result=priority_result,
        active_page="report",
    )


@app.route("/track", methods=["GET", "POST"])
def track():
    """Allow citizens to track a complaint by ID."""
    complaint = None
    images = []
    not_found = False
    queried_id = ""
    issue = None
    issue_complaints = []
    suggestions = []

    if request.method == "POST":
        queried_id = request.form.get("complaint_id", "").strip().upper()
        if queried_id:
            complaint = get_complaint_by_id(queried_id)
            if complaint:
                images = get_images_for_complaint(queried_id)
                issue = get_issue_for_complaint(queried_id)
                if issue:
                    recalculate_issue_priority(issue["issue_id"])
                    issue = get_issue_with_details(issue["issue_id"])
                    issue_complaints = issue.get("complaints", []) if issue else []
                    suggestions = issue.get("suggestions", []) if issue else []
            else:
                not_found = True
        else:
            not_found = True

    return render_template(
        "track.html",
        complaint=complaint,
        images=images,
        not_found=not_found,
        queried_id=queried_id,
        issue=issue,
        issue_complaints=issue_complaints,
        suggestions=suggestions,
        active_page="track",
    )


@app.route("/about")
def about():
    return render_template("about.html", active_page="about")


# -------------------- ADMIN AUTH --------------------

@app.route("/admin/login", methods=["GET", "POST"])
def admin_login():
    if session.get("admin_logged_in"):
        return redirect(url_for("admin_dashboard"))

    error = None
    if request.method == "POST":
        username = request.form.get("username", "").strip()
        password = request.form.get("password", "")
        user = verify_user(username, password)
        if user:
            session["admin_logged_in"] = True
            session["admin_username"] = user["username"]
            session["admin_role"] = user.get("role", "admin")
            flash("Welcome back, admin.", "success")
            next_url = request.args.get("next") or url_for("admin_dashboard")
            # only allow internal redirects
            if not next_url.startswith("/admin"):
                next_url = url_for("admin_dashboard")
            return redirect(next_url)
        error = "Invalid username or password."

    return render_template("admin_login.html", error=error, active_page="admin")


@app.route("/admin/logout")
def admin_logout():
    session.pop("admin_logged_in", None)
    session.pop("admin_username", None)
    session.pop("admin_role", None)
    flash("You have been logged out.", "info")
    return redirect(url_for("admin_dashboard"))


# -------------------- ADMIN PAGES --------------------

@app.route("/admin", methods=["GET", "POST"])
def admin_dashboard():
    # /admin doubles as the hidden admin login page: not signed in -> show login form.
    if not session.get("admin_logged_in"):
        return admin_login()

    recalculate_all_open_issue_priorities()
    stats = get_dashboard_stats()
    recent_issues = get_all_issues_with_counts()[:6]
    pending_suggestions = get_duplicate_suggestions(status="Pending")[:6]
    map_issues = get_map_issues()

    # Collect photos for recent issues (Supabase Storage via signed URLs)
    recent_issue_photos = []
    for issue in recent_issues:
        try:
            details = get_issue_with_details(issue["issue_id"])
        except Exception:
            details = None
        if details and details.get("photos"):
            recent_issue_photos.append({"issue_id": issue["issue_id"], "photos": details["photos"]})

    return render_template(
        "admin_dashboard.html",
        stats=stats,
        recent_issues=recent_issues,
        pending_suggestions=pending_suggestions,
        map_issues=map_issues,
        recent_issue_photos=recent_issue_photos,
        demo_loaded=demo_data_exists(),
        active_admin_page="dashboard",
    )


@app.route("/admin/complaints")
@admin_required
def admin_complaints():
    filters = {
        "q": request.args.get("q", "").strip(),
        "category": request.args.get("category", "").strip(),
        "status": request.args.get("status", "").strip(),
        "priority": request.args.get("priority", "").strip(),
        "location": request.args.get("location", "").strip(),
    }
    sort_by = request.args.get("sort_by", "created_at")
    sort_dir = request.args.get("sort_dir", "desc")
    complaints = get_all_complaints_admin(filters=filters, sort_by=sort_by, sort_dir=sort_dir)
    options = get_filter_options()
    return render_template(
        "admin_complaints.html",
        complaints=complaints,
        filters=filters,
        sort_by=sort_by,
        sort_dir=sort_dir,
        options=options,
        active_admin_page="complaints",
    )


@app.route("/admin/complaints/<complaint_id>")
@admin_required
def admin_complaint_detail(complaint_id):
    complaint = get_complaint_by_id(complaint_id)
    if not complaint:
        flash("Complaint not found.", "error")
        return redirect(url_for("admin_complaints"))
    images = get_images_for_complaint(complaint_id)
    issue = get_issue_for_complaint(complaint_id)
    suggestions = get_suggestions_for_complaint(complaint_id)
    if issue:
        issue = get_issue_with_details(issue["issue_id"])
    return render_template(
        "admin_complaint_detail.html",
        complaint=complaint,
        images=images,
        issue=issue,
        suggestions=suggestions,
        active_admin_page="complaints",
    )


@app.route("/admin/issues")
@admin_required
def admin_issues():
    recalculate_all_open_issue_priorities()
    issues = get_all_issues_with_counts()
    # Only main issues view (including merged for transparency)
    return render_template("admin_issues.html", issues=issues, active_admin_page="issues")


@app.route("/admin/issue/<issue_id>")
@admin_required
def admin_issue_detail(issue_id):
    recalculate_issue_priority(issue_id)
    issue = get_issue_with_details(issue_id)
    if not issue:
        flash("Issue not found.", "error")
        return redirect(url_for("admin_issues"))

    # Calculate unresolved duration for display
    unresolved_days = 0
    try:
        created_raw = str(issue.get("created_at") or "")
        status_updated_raw = str(issue.get("status_updated_at") or "")
        created_dt = None
        end_dt = None
        if created_raw:
            try:
                created_dt = datetime.fromisoformat(created_raw.replace("Z", "+00:00"))
            except Exception:
                created_dt = datetime.strptime(created_raw, "%Y-%m-%d %H:%M:%S")
        if status_updated_raw:
            try:
                end_dt = datetime.fromisoformat(status_updated_raw.replace("Z", "+00:00"))
            except Exception:
                end_dt = datetime.strptime(status_updated_raw, "%Y-%m-%d %H:%M:%S")
        end = end_dt or datetime.now()
        if created_dt is not None and end is not None:
            created_cmp, end_cmp = created_dt, end
            if created_cmp.tzinfo is not None and end_cmp.tzinfo is None:
                end_cmp = end_cmp.replace(tzinfo=created_cmp.tzinfo)
            if end_cmp.tzinfo is not None and created_cmp.tzinfo is None:
                created_cmp = created_cmp.replace(tzinfo=end_cmp.tzinfo)
            unresolved_days = max(0, (end_cmp - created_cmp).days)
    except Exception:
        unresolved_days = 0
    issue["unresolved_days"] = unresolved_days
    return render_template("admin_issue_detail.html", issue=issue, active_admin_page="issues")


@app.route("/admin/duplicates")
@admin_required
def admin_duplicates():
    suggestions = get_duplicate_suggestions()
    pending = [s for s in suggestions if s.get("status") == "Pending"]
    return render_template(
        "admin_duplicates.html",
        suggestions=suggestions,
        pending_suggestions=pending,
        thresholds=get_thresholds(),
        active_admin_page="duplicates",
    )


@app.route("/admin/priority")
@admin_required
def admin_priority():
    recalculate_all_open_issue_priorities()
    issues = [i for i in get_all_issues_with_counts() if i.get("status") != "Merged"]
    # Add calculation breakdown for transparency
    for issue in issues:
        breakdown = calculate_priority_score(
            severity=issue.get("severity", "Medium"),
            report_count=issue.get("linked_reports", issue.get("report_count", 1)),
            created_at=issue.get("created_at"),
            status=issue.get("status", "Pending"),
            category=issue.get("category", "Other"),
            safety_impact=issue.get("safety_impact"),
        )
        issue["breakdown"] = breakdown
    return render_template("admin_priority.html", issues=issues, active_admin_page="priority")


@app.route("/admin/analytics")
@admin_required
def admin_analytics():
    recalculate_all_open_issue_priorities()
    analytics = get_analytics_data()
    stats = get_dashboard_stats()
    map_issues = get_map_issues()
    return render_template(
        "admin_analytics.html",
        analytics=analytics,
        stats=stats,
        map_issues=map_issues,
        active_admin_page="analytics",
    )


# -------------------- ADMIN ACTIONS --------------------

@app.route("/admin/issue/<issue_id>/update", methods=["POST"])
@admin_required
def admin_update_issue(issue_id):
    issue = get_issue_by_id(issue_id)
    if not issue:
        flash("Issue not found.", "error")
        return redirect(url_for("admin_dashboard"))

    severity = request.form.get("severity", issue.get("severity", "Medium"))
    safety_impact = request.form.get("safety_impact", issue.get("safety_impact", "Medium"))
    status = request.form.get("status", issue.get("status", "Pending"))
    admin_notes = request.form.get("admin_notes", issue.get("admin_notes") or "").strip()

    if severity not in ALLOWED_SEVERITIES:
        severity = "Medium"
    if safety_impact not in ALLOWED_SAFETY:
        safety_impact = "Medium"
    if status not in ALLOWED_STATUSES:
        flash("Invalid status value.", "error")
        return redirect(request.referrer or url_for("admin_issue_detail", issue_id=issue_id))

    old_status = issue.get("status")
    update_issue(issue_id, severity=severity, safety_impact=safety_impact, admin_notes=admin_notes)

    # Status update handles timestamps, complaint sync, and logging
    if status != old_status:
        note = f"Status changed from {old_status} to {status} by admin."
        update_issue_status(issue_id, status, updated_by=session.get("admin_username", "admin"), note=note)
    else:
        # still sync note/timestamp fields are unchanged; no-op
        pass

    recalculate_issue_priority(issue_id)
    flash("Issue updated and priority recalculated.", "success")
    return redirect(request.referrer or url_for("admin_issue_detail", issue_id=issue_id))


@app.route("/admin/issue/<issue_id>/status", methods=["POST"])
@admin_required
def admin_update_issue_status(issue_id):
    issue = get_issue_by_id(issue_id)
    if not issue:
        flash("Issue not found.", "error")
        return redirect(url_for("admin_dashboard"))

    new_status = request.form.get("status", "").strip()
    note = request.form.get("note", "").strip()
    if new_status not in ALLOWED_STATUSES:
        flash("Invalid status value.", "error")
        return redirect(request.referrer or url_for("admin_issue_detail", issue_id=issue_id))

    old_status = issue.get("status")
    if new_status == old_status and not note:
        flash("No status change detected.", "info")
        return redirect(request.referrer or url_for("admin_issue_detail", issue_id=issue_id))

    update_issue_status(
        issue_id,
        new_status,
        updated_by=session.get("admin_username", "admin"),
        note=note or f"Status changed from {old_status} to {new_status}.",
    )
    recalculate_issue_priority(issue_id)
    flash("Status updated successfully.", "success")
    return redirect(request.referrer or url_for("admin_issue_detail", issue_id=issue_id))


@app.route("/admin/suggestion/<int:suggestion_id>/<action>", methods=["POST"])
@admin_required
def admin_review_suggestion(suggestion_id, action):
    suggestion = get_duplicate_suggestion_by_id(suggestion_id)
    if not suggestion:
        flash("Suggestion not found.", "error")
        return redirect(url_for("admin_duplicates"))

    if suggestion.get("status") != "Pending":
        flash("This suggestion was already reviewed.", "warning")
        return redirect(request.referrer or url_for("admin_duplicates"))

    if action == "confirm":
        source_issue_id = suggestion["source_issue_id"]
        target_issue_id = suggestion["target_issue_id"]
        if source_issue_id == target_issue_id:
            flash("Invalid suggestion (same issue).", "error")
            return redirect(url_for("admin_duplicates"))

        transfer_issue_complaints(source_issue_id, target_issue_id)
        mark_issue_merged(source_issue_id, target_issue_id)
        set_duplicate_suggestion_status(suggestion_id, "Confirmed")
        recalculate_issue_priority(target_issue_id)
        recalculate_issue_priority(source_issue_id)
        flash(f"Duplicate confirmed. Complaints from {source_issue_id} were linked to {target_issue_id}.", "success")
    elif action == "reject":
        set_duplicate_suggestion_status(suggestion_id, "Rejected")
        flash("Duplicate suggestion rejected. No complaints were merged.", "info")
    else:
        flash("Invalid action.", "error")

    return redirect(request.referrer or url_for("admin_duplicates"))


@app.route("/admin/recalculate", methods=["POST"])
@admin_required
def admin_recalculate_all():
    recalculate_all_open_issue_priorities()
    flash("Priority scores recalculated for all open issues.", "success")
    return redirect(request.referrer or url_for("admin_dashboard"))

@app.route("/admin/load-demo-data", methods=["POST"])
@admin_required
def admin_load_demo_data():
    """Admin-only: insert labelled hackathon demo data (no overwrite, no duplicates)."""
    if demo_data_exists():
        flash("Hackathon demo data is already loaded. No changes were made.", "warning")
        return redirect(request.referrer or url_for("admin_dashboard"))

    # Upload a clearly labelled placeholder image to Supabase Storage for demo records.
    demo_storage_path = "demo/DEMO_PLACEHOLDER_SAMPLE_NOT_REAL_EVIDENCE.png"
    placeholder_local = os.path.join(BASE_DIR, "static", "images", "demo_placeholder.png")
    try:
        if os.path.exists(placeholder_local):
            with open(placeholder_local, "rb") as f:
                upload_complaint_image(f.read(), demo_storage_path, "image/png")
    except Exception:
        # Non-fatal: demo records can still be inserted without image.
        app.logger.warning("Demo placeholder image could not be uploaded to Supabase Storage; continuing without demo image.")

    try:
        result = load_hackathon_demo_data(demo_storage_path)
    except Exception:
        app.logger.exception("Failed to load demo data")
        flash("Demo data could not be loaded. Existing data was not removed.", "error")
        return redirect(request.referrer or url_for("admin_dashboard"))

    if result.get("inserted"):
        recalculate_all_open_issue_priorities()
        flash("Hackathon demo data loaded successfully (labelled DEMO records). Existing complaints were not changed.", "success")
    else:
        flash("Hackathon demo data is already loaded. No changes were made.", "warning")
    return redirect(request.referrer or url_for("admin_dashboard"))


# -------------------- STATIC/UTILITY --------------------

@app.route("/uploads/<path:filename>")
def uploaded_file(filename):
    """Legacy local-upload route.

    After Supabase Storage migration, images are served via signed URLs.
    This route remains only for backward compatibility and returns 404 for missing local files.
    """
    local_path = os.path.join(BASE_DIR, "uploads", filename)
    if os.path.exists(local_path):
        # Serve legacy local file if it exists (old records/dev artifacts).
        from flask import send_from_directory
        return send_from_directory(os.path.join(BASE_DIR, "uploads"), filename)
    return ("Image not available locally (migrated to Supabase Storage).", 404)


@app.errorhandler(413)
def too_large(_error):
    return render_template(
        "report.html",
        errors=["Uploaded files are too large. Please keep each image under 5 MB."],
        form_data={},
        active_page="report",
    ), 413


if __name__ == "__main__":
    app.run(debug=DEBUG)

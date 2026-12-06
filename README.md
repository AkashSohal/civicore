# CIVICFIX AI - Smart Civic Issue Detection & Prioritisation System

CivicFix AI is a hackathon-ready web application that helps citizens report local civic problems and helps administrators review, prioritise, and manage them. It is an **AI-assisted decision-support prototype** for demonstration purposes and is **not connected to government authorities**.

## What the project does

Citizens can:
- Report civic issues (pothole, garbage, streetlight, drainage, water leakage, public infrastructure, other)
- Upload photo evidence (up to 5 images)
- Capture GPS location (with manual location fallback)
- Submit a complaint and receive a unique Complaint ID
- Track complaint status and latest admin update using the Complaint ID

Admins can:
- Log in securely (session-based)
- View dashboard statistics and issue map
- View/search/filter complaints
- View grouped main issues
- Review AI duplicate suggestions (confirm/reject)
- Recalculate priority scores
- Update issue status (Pending / In Progress / Resolved) and admin notes
- View analytics charts
- Load a labelled hackathon demo dataset (one-time, safe insert)

## AI/logic features (transparent prototype)

- **Duplicate detection (rule-based AI assistance):** compares category, location proximity (Haversine distance), and description similarity (TF-IDF + cosine similarity) to suggest possible duplicates.
- **Priority scoring:** calculates a 0-100 score using severity, report count, unresolved duration, and safety impact.
- **Human-in-the-loop:** duplicate matches are suggestions only; admin must confirm/reject.

## Tech stack

- **Frontend:** HTML, CSS, Bootstrap 5, JavaScript
- **Backend:** Python, Flask
- **Database:** Supabase PostgreSQL
- **Storage:** Supabase Storage (bucket: `civicfix-images`)
- **AI/ML utilities:** scikit-learn (TF-IDF + cosine similarity)
- **Charts/Maps:** Chart.js, Leaflet.js + OpenStreetMap
- **Supabase integration:** official `supabase` Python client (backend only)

## Project structure

```text
CIVICFIX_AI/
|-- app.py                     # Flask routes, admin actions, Supabase upload flow
|-- database.py                # Supabase DB/storage data layer
|-- ai_engine.py               # Duplicate detection logic (local)
|-- priority_engine.py         # Priority score calculation
|-- migrate_sqlite_to_supabase.py  # Legacy SQLite -> Supabase migration helper
|-- supabase_schema.sql        # Supabase PostgreSQL schema + RLS + storage policies
|-- render.yaml                 # Render deployment blueprint
|-- Procfile                    # Gunicorn process entry
|-- SUPABASE_SETUP.md          # Supabase setup and test checklist
|-- PROJECT_AUDIT.md           # Audit of existing project + migration plan
|-- TESTING_REPORT.md          # Phase 13 end-to-end test report
|-- DEPLOYMENT_GUIDE.md        # Render/GitHub deployment guide
|-- requirements.txt
|-- README.md
|-- HACKATHON_PRESENTATION.md
|-- uploads/                   # Legacy local uploads (not used for new Supabase uploads)
|-- static/
|   |-- css/style.css
|   |-- js/main.js
|   `-- images/
`-- templates/                 # Public + admin HTML templates
```

## How to run on Windows (PowerShell) with Supabase

### 1. Install Python
- Install Python 3.10+ from https://www.python.org/downloads/
- During installation, enable **"Add Python to PATH"**.

Verify:
```powershell
python --version
```

### 2. Open the project folder
```powershell
cd C:\Users\amrit\OneDrive\Documents\civicore
```

### 3. (Recommended) Create and activate a virtual environment
```powershell
python -m venv venv
.\venv\Scripts\Activate.ps1
```

If PowerShell blocks activation, run this once (current user) and try again:
```powershell
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
```

### 4. Install dependencies
```powershell
pip install -r requirements.txt
```

### 5. Configure Supabase environment variables
1. Copy `.env.example` to `.env`
2. Fill in:
   - `SUPABASE_URL`
   - `SUPABASE_KEY` (use the **service role key** for backend only)
   - `SECRET_KEY`

> Important: never expose the service role key in frontend/browser code. This project uses it only in Flask backend code.

### 6. Set up Supabase database and storage
Run the SQL in `supabase_schema.sql` in the Supabase SQL Editor.

This creates:
- tables (`users`, `complaints`, `main_issues`, `issue_complaint_links`, `duplicate_matches`, `issue_updates`)
- RLS policies (deny public/anon access)
- `civicfix-images` storage bucket and storage deny policies for anon access

See `SUPABASE_SETUP.md` for the full step-by-step checklist.

### 7. Run the application
```powershell
python app.py
```

### 8. Open in browser
```text
http://127.0.0.1:5000
```

### 9. Production-style run (Gunicorn)
```bash
gunicorn -b 0.0.0.0:8000 app:app
```

## Deployment

The app is prepared for deployment on **Render**:

- `render.yaml` – Render blueprint (web service, Python runtime, Gunicorn start command).
- `Procfile` – `web: gunicorn app:app`.
- `requirements.txt` – includes Gunicorn.

Deploy steps are documented in `DEPLOYMENT_GUIDE.md`.


## Demo admin credentials

- **Username:** `admin`
- **Password:** `admin123`

Admin login page: http://127.0.0.1:5000/admin/login

## Hackathon demo data (safe)

In the Admin Dashboard, click **"Load Hackathon Demo Data"**.

This will:
- Insert labelled sample complaints/issues for a presentation scenario
- **Not delete** existing complaints
- **Not overwrite** existing data
- Insert only once (button is disabled after load; marker prevents repeats)
- Use a clearly labelled placeholder image (DEMO_PLACEHOLDER...) marked as **not real civic evidence**

Demo scenario inserted:
- **ISSUE-DEMO-001 (Pothole, Main Road, Bidar):** 5 reports, Critical, 10 days unresolved (grouped same-issue reports)
- **ISSUE-DEMO-002 (Garbage, College Road, Bidar):** 2 reports, Medium, 3 days unresolved
- **ISSUE-DEMO-003 (Streetlight, Market Road, Bidar):** 3 reports, High, 5 days unresolved
- **ISSUE-DEMO-004 (Pothole, pending duplicate suggestion):** a separate pothole report that appears as a **pending duplicate suggestion** so admins can confirm/reject live

## How to demonstrate (recommended flow)

1. Open homepage (`/`) and show problem/solution + stats.
2. Submit a pothole complaint from `/report` (include 1-3 photos and use GPS location if available).
3. Show the success page with generated Complaint ID.
4. Open `/track`, enter the Complaint ID, and show complaint status/details.
5. Submit another similar pothole complaint (same category, nearby location, similar description).
6. Log in to admin (`admin` / `admin123`) and open **Duplicate Detection**.
7. Confirm the duplicate suggestion (or use the preloaded pending DEMO pothole suggestion).
8. Open the target issue in **Main Issues** and show increased report count + updated priority score.
9. Change status to **In Progress**, then **Resolved** (add note).
10. Track the same complaint again and show updated status/timeline/admin update.
11. Open **Analytics** to show charts and map update from live database data.

## Functional checklist (manual)

- Homepage loads
- Complaint submission works
- Image upload validation works (type/size/count)
- Images upload to Supabase Storage bucket `civicfix-images`
- Complaint stored in Supabase PostgreSQL
- Complaint ID generated and shown
- Tracking works by Complaint ID
- Uploaded images display in success/track/admin pages
- Duplicate suggestions generated for similar reports
- Admin can confirm/reject duplicates
- Priority recalculates
- Status updates sync to tracking page
- Dashboard/analytics update from DB

## Security & validation notes (prototype)

- Password hashing for admin (`werkzeug.security`)
- Session-based admin protection for admin routes
- Supabase backend access uses service-role key on server only (never frontend)
- RLS enabled with deny policies for anon/public access (defense in depth)
- File upload extension + size validation
- Unique image filenames and per-complaint storage paths
- Basic input validation on complaint form
- Jinja auto-escaping for safe display of user-submitted content
- Demo data loader is admin-only and prevents duplicate insertion

## Notes / limitations

- Hackathon prototype (not production-hardened)
- No real government integration or dispatch system
- Duplicate detection and priority scoring are decision-support aids, not final automated decisions
- Browser geolocation depends on user permission and device support
- End-to-end Supabase testing requires real Supabase credentials and a configured project

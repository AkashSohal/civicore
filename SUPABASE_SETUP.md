# Supabase Setup (CivicFix AI)

This project uses **Supabase PostgreSQL** for data and **Supabase Storage** for complaint images. The Flask backend uses the official `supabase` Python client and a **service role key** (server-side only).

## 1) Create a Supabase project

1. Go to https://supabase.com and create a new project.
2. Wait for the database to finish provisioning.

## 2) Get backend credentials (server-side only)

From Supabase Dashboard:

- **Project URL** -> use as `SUPABASE_URL`
- **Service role key** -> use as `SUPABASE_KEY` (backend only)

> Do **not** put the service role key in frontend JavaScript or browser code.
> Do **not** commit `.env` to GitHub.

## 3) Create `.env`

Copy `.env.example` to `.env` and fill values:

```env
SUPABASE_URL=https://YOUR-PROJECT-REF.supabase.co
SUPABASE_KEY=YOUR_SUPABASE_SERVICE_ROLE_KEY
SECRET_KEY=change-this-to-a-long-random-secret
FLASK_DEBUG=0
```

Notes:

- `SUPABASE_KEY` can also be named `SUPABASE_SERVICE_ROLE_KEY` in code, but this project uses `SUPABASE_KEY` in `.env.example`.
- The app reads `.env` automatically via `python-dotenv`.
- `FLASK_DEBUG=0` disables Flask debug mode (required for production; set `FLASK_DEBUG=1` only for local development).

## 4) Run the SQL schema

1. Open Supabase Dashboard -> **SQL Editor**.
2. Create a new query.
3. Paste and run the contents of `supabase_schema.sql`.

This creates:

- Tables: `users`, `complaints`, `main_issues`, `issue_complaint_links`, `duplicate_matches`, `issue_updates`
- Indexes / FK relationships
- Triggers (updated_at)
- RLS enabled + deny policies for anon/public access
- Storage bucket `civicfix-images` (private) + storage deny policies for anon access

## 5) Verify the storage bucket

In Supabase Dashboard -> **Storage**:

- Confirm bucket exists: `civicfix-images`
- Bucket should remain **private** (recommended)
- The app uploads from Flask backend and generates **signed URLs** for display

If the bucket was not created by SQL in your project setup, create it manually with the same name: `civicfix-images`.

## 6) Install dependencies and run the app

```powershell
cd C:\Users\amrit\OneDrive\Documents\civicore
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
python app.py
```

Open: `http://127.0.0.1:5000`

Production-style local run:

```bash
gunicorn -b 0.0.0.0:8000 app:app
```

## 7) Functional test checklist (required before claiming integration complete)

### A. Database connection
- Start app (`python app.py`)
- Confirm no Supabase config/import errors
- Open homepage `/` and admin login `/admin/login`

### B. Complaint submission
- Submit a complaint from `/report`
- Confirm a Complaint ID is generated
- Confirm row is inserted in `complaints` table

### C. Image upload to Supabase Storage
- Upload 1-5 images (JPG/PNG/WEBP, <= 5 MB each)
- Confirm objects appear in `civicfix-images` bucket under `complaints/<complaint_id>/...`
- Confirm `complaints.image_paths` contains storage paths (JSON array)

### D. Image retrieval/display
- Open success page after submission
- Open `/track` and search the complaint ID
- Open admin complaint/issue detail pages
- Confirm images render (signed URLs)

### E. Tracking
- Track by Complaint ID and verify details/status/timeline display

### F. Duplicate detection
- Submit two similar complaints (same category, nearby location, similar description)
- Confirm a duplicate suggestion appears in admin Duplicate Detection

### G. Priority scoring
- Confirm issue priority score/label is calculated and visible in admin issue views
- Use "Recalculate Priorities" and confirm no errors

### H. Admin dashboard
- Confirm dashboard stats, complaints list, issues list, analytics, and map load from Supabase data

### I. Status updates
- Update an issue status from admin (Pending/In Progress/Resolved) with a note
- Confirm the tracking page shows updated status and latest admin update

## 8) Demo data (safe)

On Admin Dashboard, click **Load Hackathon Demo Data**.
- Inserts labelled demo records only once
- Does not overwrite existing data
- Uploads a labelled demo placeholder image to Supabase Storage (if available locally)

## 9) Migration from legacy SQLite (if applicable)

If a legacy local SQLite database exists (`database/civicfix.db`), run:

```powershell
python migrate_sqlite_to_supabase.py
```

The script copies complaints/issues/links/duplicates/updates into Supabase while preserving complaint IDs and never deletes the local SQLite file.

## 10) Troubleshooting

- **`Supabase is not configured...`**: check `.env` has `SUPABASE_URL` and `SUPABASE_KEY`
- **Import error for supabase**: rerun `pip install -r requirements.txt`
- **Image upload fails**: confirm bucket `civicfix-images` exists and SQL/schema was applied
- **Images not visible**: check signed URL generation works and bucket name matches `civicfix-images`
- **RLS/auth confusion**: backend should use service role key; anon/public clients are denied by RLS policies in this schema

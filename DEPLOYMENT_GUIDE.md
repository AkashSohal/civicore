# CIVICFIX AI – Deployment Guide

## 1. Architecture for deployment

```text
GitHub (CivicFix AI repo)
        │
        ▼
Render (Web Service – Python)
        │  build: pip install -r requirements.txt
        │  start: gunicorn app:app
        ▼
Flask (Gunicorn)  ──► Supabase PostgreSQL (service role key)
        │
        ▼
Supabase Storage (bucket: civicfix-images, private) ──► signed URLs
```

---

## 2. Prerequisites

1. GitHub repository containing this project.
2. Supabase project (free tier is enough for hackathon/demo).
3. Render account (free web services).

---

## 3. Supabase setup (before Render deploy)

1. Create a Supabase project at https://supabase.com/dashboard.
2. Get **Project URL** and **service_role key**.
3. Open **SQL Editor** → run `supabase_schema.sql` (creates tables, indexes, FKs, RLS, triggers, bucket).
4. Confirm bucket `civicfix-images` exists and is **private**.
5. Copy `.env.example` → `.env` locally and fill:

```env
SUPABASE_URL=https://YOUR-PROJECT-REF.supabase.co
SUPABASE_KEY=YOUR_SUPABASE_SERVICE_ROLE_KEY
SECRET_KEY=<long-random-secret>
FLASK_DEBUG=0
```

Never commit `.env`.

---

## 4. Render deployment steps

1. Push code to GitHub.
2. In Render: **New → Web Service** → connect repo.
3. Runtime: **Python** (build command `pip install -r requirements.txt`, start command `gunicorn app:app`).
4. Add environment variables (or let Render generate `SECRET_KEY`):
   - `SUPABASE_URL` – from Supabase
   - `SUPABASE_KEY` – service role key
   - `SECRET_KEY` – generated
   - `FLASK_DEBUG` – `0`
5. Deploy.

`render.yaml` is provided for blueprint-based deploys.

---

## 5. Local production-style run

```bash
pip install -r requirements.txt
gunicorn -b 0.0.0.0:8000 app:app
```

---

## 6. GitHub integration notes

- `.gitignore` excludes `.env` and local DB/uploads artifacts.
- `!.env.example` is committed intentionally.
- No secrets in code or templates.

---

## 7. Post-deploy verification checklist

- [ ] Home page loads.
- [ ] Admin login works.
- [ ] Complaint submission writes to Supabase.
- [ ] Image upload writes to `civicfix-images`.
- [ ] Tracking works.

See `SUPABASE_SETUP.md` and `TESTING_REPORT.md`.

---

## 8. Troubleshooting

- `Supabase is not configured` → set env vars.
- Upload fails → bucket missing / private policy.
- Images not visible → signed URL expiry / bucket policy.

See `SUPABASE_SETUP.md` → Troubleshooting.

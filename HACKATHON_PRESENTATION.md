# CIVICFIX AI - Hackathon Presentation

## 1. Problem Statement
Urban civic issues such as potholes, garbage accumulation, broken streetlights, drainage overflow, and water leakage are often reported through fragmented channels or not reported at all. When reports are collected, authorities may face:
- Duplicate complaints for the same issue
- No clear way to prioritize urgent problems
- Poor visibility into complaint status for citizens
- Delayed response due to unstructured information

This leads to slower resolution, reduced transparency, and lower citizen trust.

## 2. Proposed Solution
**CivicFix AI** is a web-based, AI-assisted civic issue reporting and prioritization prototype.

It allows citizens to submit complaints with photos and location, stores reports in a structured database, groups similar complaints into a main issue, and calculates a priority score to support administrators in taking action.

The system also provides complaint tracking, an admin dashboard, duplicate review, and analytics.

> Important: CivicFix AI is an **AI-assisted decision-support prototype** and is **not connected to government authorities**.

## 3. Project Objectives
- Make civic issue reporting simple and accessible for citizens
- Capture structured complaint data (category, location, description, photo evidence)
- Detect potential duplicate complaints to reduce noise
- Prioritize issues using transparent scoring rules
- Provide admins with a dashboard to review and manage issues
- Enable citizens to track complaint progress by Complaint ID
- Deliver a reliable, demo-ready hackathon prototype

## 4. Technology Stack
- **Frontend:** HTML5, CSS3, Bootstrap 5, JavaScript
- **Backend:** Python (Flask)
- **Database:** Supabase PostgreSQL (hosted PostgreSQL)
- **AI / Logic:** scikit-learn (TF-IDF + cosine similarity) for description matching
- **Maps:** Leaflet.js + OpenStreetMap
- **Charts:** Chart.js
- **Image Upload Handling:** Flask + Supabase Storage SDK (bucket: `civicfix-images`, private, signed URLs)

## 5. System Architecture
### High-level flow
1. **Citizen Portal (Web UI)**
   - User submits complaint form (details + photo + location)
2. **Flask Backend**
   - Validates inputs and file uploads
   - Saves complaint and image metadata in Supabase PostgreSQL
   - Creates/links a main issue record
   - Runs duplicate detection against existing issues
   - Calculates priority score
3. **Supabase PostgreSQL Database**
   - Stores complaints, images, issues, issue links, duplicate suggestions, status logs, admin users
4. **Supabase Storage**
   - Stores uploaded complaint photographs (private bucket, server-side signed URLs)
5. **Admin Dashboard**
   - Admin reviews complaints/issues
   - Confirms/rejects duplicate suggestions
   - Updates status/severity/safety impact/notes
   - Views analytics and map
6. **Citizen Tracking**
   - Citizen checks status using Complaint ID

### Architecture style
- Monolithic Flask web application (simple, reliable for hackathon demo)
- Server-rendered templates (Jinja2) + lightweight JavaScript for UX features

## 6. Working Methodology
1. Citizen opens the reporting page and fills complaint details.
2. Citizen uploads photos and optionally captures GPS coordinates.
3. Flask validates the form and stores the complaint in Supabase PostgreSQL.
4. A unique Complaint ID is generated (e.g., CF-2026-0001).
5. The system creates a main issue (or links to issue workflow) and stores metadata.
6. Duplicate detection compares the new complaint with existing open issues.
7. If a potential match is found, a **duplicate suggestion** is stored for admin review (no auto-merge).
8. Priority score is calculated and displayed in admin views.
9. Admin reviews, confirms/rejects duplicates, and updates status.
10. Citizen tracks the complaint and sees latest status updates.

## 7. Duplicate Detection Explanation
The duplicate engine compares a new complaint with existing same-category issues using three signals:

### A. Category match
- Same category -> strong signal
- Different category -> not considered for duplicate suggestion (in current prototype)

### B. Location proximity (Haversine distance)
- Uses latitude/longitude when available
- Distance is converted to a location score (closer = higher score)
- If coordinates are missing, a neutral location score is used so text/category can still help

### C. Description similarity (TF-IDF + cosine similarity)
- Complaint descriptions are cleaned (lowercased, punctuation removed, stop words removed)
- TF-IDF vectorization converts text into numeric vectors
- Cosine similarity measures how similar descriptions are

### Final decision
A weighted score is calculated:
- **Location:** 50%
- **Description:** 35%
- **Category:** 15%

Classification:
- **Strong Potential Duplicate:** score >= 75
- **Possible Duplicate:** score >= 50
- Below 50: not suggested as duplicate

**Safety/control:** The system does **not** auto-merge complaints. Admin confirmation is required.

## 8. Priority Scoring Formula
Priority Score (0-100) is calculated as:

Priority Score = (Severity Score * 0.40) + (Report Count Score * 0.30) + (Duration Score * 0.20) + (Safety Impact Score * 0.10)

### Component scoring
- **Severity Score**
  - Low = 25, Medium = 50, High = 75, Critical = 100
- **Report Count Score** (log-scaled, capped)
  - More reports increase urgency quickly, then taper off
  - Capped at 10 reports for normalization
- **Duration Score**
  - Based on unresolved age (days)
  - Older unresolved issues get higher scores (capped at 30 days)
  - Resolved issues get duration pressure 0
- **Safety Impact Score**
  - Low = 20, Medium = 50, High = 80, Critical = 100
  - Category-based default is used if admin has not set a custom safety impact

### Priority labels
- **Critical:** >= 80
- **High:** 60-79
- **Medium:** 40-59
- **Low:** < 40

This makes prioritization transparent and easy to explain during judging.

## 9. Database Structure
Supabase PostgreSQL database: tables created via `supabase_schema.sql`

### Main tables
- **complaints**
  - Stores citizen complaint records
  - Key fields: complaint_id, citizen details, category, description, location, lat/lon, status, priority, timestamps, linked issue
- **main_issues**
  - Main grouped issue records (one issue can represent multiple complaints)
  - Key fields: issue_id, category, title/description, location, severity, safety impact, priority score/label, report count, status, timestamps
- **issue_complaints**
  - Many-to-many style link table between issues and complaints
  - Tracks relation type (Primary, Confirmed Duplicate, etc.)
- **duplicate_suggestions**
  - Stores AI duplicate match suggestions and scores
  - Supports admin review status (Pending, Confirmed, Rejected)
- **status_updates**
  - Logs issue/complaint status changes for traceability
- **users**
  - Admin login users (password hash stored)

## 10. Innovation and Uniqueness
- **Citizen + Admin workflow in one prototype** (reporting to resolution tracking)
- **AI-assisted duplicate detection** to reduce repeated complaint noise
- **Transparent priority scoring formula** (easy to audit and explain)
- **Human-in-the-loop validation** for duplicate merges
- **Map + analytics dashboard** for quick situational awareness
- **Demo-safe data loader** for reliable hackathon presentations (no overwrite, no accidental duplicates)
- **Clear prototype disclaimer** to avoid misrepresentation as an official government system

## 11. Future Scope
- Integrate government/municipal APIs and role-based departmental workflows
- Add SMS/email/WhatsApp notifications for complaint updates
- Add image classification for automatic category/severity hints
- Use better geocoding/reverse-geocoding and map clustering
- Add SLA tracking, escalation rules, and assignment to field teams
- Multi-language citizen interface
- Mobile app / PWA for offline-friendly reporting
- Advanced analytics (hotspot prediction, trend forecasting)
- Audit logs and stronger production security (CSRF, rate limiting, RBAC)

## 12. Limitations
- Prototype only; **not connected to government authorities**
- Uses Supabase PostgreSQL database and Supabase Storage for images (not local file storage)
- Duplicate detection is heuristic and may produce false positives/negatives
- Priority score is a decision-support aid, not an official policy engine
- No real-time field workforce dispatch or citizen notification system
- Geolocation depends on browser permission/device accuracy
- Demo placeholder images are used for sample data (clearly labelled, not real evidence)

## 13. Demo Credentials (for judges)
- Admin Username: `admin`
- Admin Password: `admin123`

## 14. Quick Demo Script (30-60 sec)
1. Submit a pothole complaint with photo and location.
2. Show Complaint ID and track it.
3. Submit a similar pothole complaint.
4. Open admin Duplicate Detection and confirm match.
5. Show report count + priority score increase.
6. Change status to In Progress / Resolved and verify tracking page updates.

# CAMPUS360 — Detailed Project Information & Viva Reference

## 1. Project Overview (How to Explain It in 30 Seconds)

**CAMPUS360 – Unified College Management, Academic Portal & AI-Assisted Grading System** is a unified, role-based smart campus and academic management platform built for **Karavali Institute of Technology, Mangalore** (aligned with **VTU 2022 Scheme**). It replaces fragmented tools (paper attendance registers, Excel mark sheets, WhatsApp notice groups, and scattered study-note links) with three connected web portals—**Admin**, **Lecturer**, and **Student**—backed by a Python + SQLite server, optional Supabase PostgreSQL cloud sync, and a **zero-auth `g4f` (`g4f-working`) AI Grading & Bulk Class Result Publisher** service.

- **Submitted By (2026–27, Dept. of CSE, KIT Mangalore):**
  - Shreeshant R H (`4KM24CS086`)
  - Tarun D (`4KM24CS103`)
  - U M Sugam (`4KM24CS105`)
  - Vinay S D (`4KM24CS112`)
- **Guide:** Ms. Aswani M, Assistant Professor
- **Live Site:** [https://devsum1614-source.github.io/campus360/](https://devsum1614-source.github.io/campus360/)

---

## 2. System Architecture & Key Files

| Layer | File / Service | Port / Tech | Purpose |
| :--- | :--- | :--- | :--- |
| **Entry & Auth UI** | `campus360-login.html`, `campus360-reset-password.html` | HTML5, CSS3, Vanilla JS | Role-locked login (`admin`, `lecturer`, `student`) and 6-digit OTP password reset |
| **Role Portals** | `campus360-student-profile.html`, `campus360-lecturer-portal.html`, `campus360-admin-portal.html` | Glassmorphic UI, `localStorage` sync | Dedicated dashboards for each role with light/dark theme sync and role-isolated sessions |
| **Unified Backend** | `campus360_server.py` | Python `ThreadingHTTPServer` (`127.0.0.1:5000`) | Serves portals, REST APIs, HMAC auth tokens, timetable/events/notices sync, and multipart uploads (`./uploads/`) |
| **AI Grading & Bulk Result API** | `grading_server.py`, `grading-portal.js`, `g4f_working/working_results.txt` | Python (`127.0.0.1:3001`) + `g4f` (`AgentTools/auto` + Cloudflare fallback) | Single-response rubric AI grading + **Bulk Class Result File AI extraction & publishing** (CSV, XLSX, PDF, TXT, JSON) |
| **Local Databases** | `campus360.db`, `campus360-grading.sqlite3` | SQLite 3 | Stores users, departments, timetable, announcements, events, materials, assignments, submissions, attendance, queries, audit logs, reset codes, and marks |
| **Cloud Sync (Optional)** | `supabase-config.js`, `supabase-schema.sql` | Supabase PostgreSQL + RLS + Storage | Optional cloud persistence and Row-Level Security policies |

---

## 3. Features by Portal

### Student Portal (`campus360-student-profile.html`) — 13 Tabs
1. Student Profile (role-isolated session & Digital Student ID)
2. Timetable (live Monday–Saturday sync from Admin & Lecturer portals)
3. Documents (10th / 2nd PU document vault)
4. Announcements (live filtered college & department circulars)
5. Marks & Results (**Internal Assessment Marks table + Published Test Results & Faculty Feedback cards** with AI-assisted review badges and downloadable result files, filtered by student USN)
6. Notes (VTU-Circle library — **479+ resources** across Computer Science, EC, AIML, CSDS, Aeronautics)
7. Assignments (submission status & tracking)
8. Calendar (academic events & IA schedule)
9. Events (online event registration)
10. Placements (drives & eligibility)
11. Queries (direct Q&A with lecturers)
12. Feedback
13. Activity History

### Lecturer Portal (`campus360-lecturer-portal.html`) — 11 Tabs
1. Lecturer Profile & Overview
2. Assigned Students (account & doc management)
3. Manual Attendance Marking
4. Internal Marks & AI-Assisted Results (**AI Bulk Class Result Publisher** for CSV/XLSX/PDF/TXT/JSON files + Single-Response `g4f` AI Grading + Manual Result Entry & Ledger)
5. VTU-Circle Notes Upload & Library (branch, 2022 scheme, semester, subject, module)
6. Assignments & Submissions
7. Announcements (publish & delete)
8. Academic Events & Registrations
9. Student Queries (reply & resolve)
10. Activity History
11. Class Timetable (publish & sync with Student & Admin portals)

### Admin Portal (`campus360-admin-portal.html`) — 6 Tabs
1. Admin Dashboard (live KPIs)
2. Accounts (create/manage Admin, Lecturer, Student accounts)
3. Departments (5 KIT departments & HOD management)
4. Audit Logs (tamper-evident activity tracking)
5. AI Grading & Results (**AI Bulk Class Result Publisher** + Single-Response `g4f` AI Grading + Published Results Ledger)
6. Timetable, Events & Notices (cross-portal publishing)

---

## 4. Backend APIs & Security Design

### Authentication & Cryptography (`campus360_server.py`)
- **Password Hashing:** `PBKDF2-HMAC-SHA256` with a random 16-byte salt and `100,000` iterations.
- **Session Tokens:** Base64url-encoded JSON payload (`uid`, `role`, `email`, 7-day `exp`) signed with `HMAC-SHA256`.
- **Key Endpoints (`:5000`):**
  - `/api/health`, `/api/login`, `/api/forgot-password`, `/api/verify-reset-code`, `/api/reset-password`
  - `/api/admin/dashboard`, `/api/admin/users`, `/api/admin/departments`
  - `/api/student/dashboard`, `/api/students`
  - `/api/timetable`, `/api/announcements`, `/api/events`
  - `/api/materials` (`GET` / `POST` / `DELETE`), `/api/assignments`, `/api/submissions`, `/api/attendance`, `/api/queries`

---

## 5. `g4f-working` AI Grading & Bulk Result Publishing Pipeline (`grading_server.py`)

- **Endpoints (`:3001`):**
  - `GET /api/health` — Reports `g4f-working` engine status, active primary provider, and fallback list.
  - `POST /api/grade/suggest` — Single-response rubric evaluation returning suggested score, standing, and constructive feedback.
  - `POST /api/results/bulk-ai` — Accepts a single uploaded class result file (**CSV, `.xlsx`, PDF, TXT, or JSON**) containing all students' results, extracts text (`openpyxl` / `pypdf` / UTF-8), sends to `g4f`, normalizes every student's record, enriches missing names from `campus360.db`, and either returns a preview or immediately publishes all student results (`autoPublish: true`).
  - `POST /api/marks/bulk` — Publishes a reviewed batch of student results in one atomic SQLite transaction.
  - `GET / POST / DELETE /api/marks` & `GET /api/marks/<id>/file` — Manage individual results and downloadable marks cards.
- **Deterministic Server-Side Guardrails:**
  - Validates score bounds (`0 <= score <= maxScore`) and rejects invalid/out-of-range AI outputs.
  - Computes standing deterministically: **Distinction** ($\ge 80\%$), **Good** ($\ge 60\%$), **Needs Focus** ($< 60\%$).
  - Enforces strict loopback CORS origin checks (`localhost` / `127.0.0.1` only).

---

## 6. Automated Testing Summary (10/10 Passing)

- `tests/test_campus360_server.py` (3 suites): Role-locked login, 5-department CRUD, VTU-Circle uploads, assignments/attendance/queries, and timetable/announcements/events cross-portal sync.
- `tests/test_grading_server.py` (7 suites): `g4f` AI suggestion & standing rules, out-of-range rejection, explicit approval & SQLite persistence, remote origin blocking (HTTP 403), result file attachment download, manual standing override, and **bulk class result file AI extraction & publishing to all students**.

---

## 7. Quick Answers for Common Viva / Panel Questions

- **Why use `g4f-working` instead of paid APIs or heavy local LLMs like Ollama?**  
  Ollama requires 8–16 GB RAM and multi-gigabyte model downloads on every college PC and suffers from slow cold-start timeouts. `g4f-working` uses a curated, verified list of zero-auth AI providers (`AgentTools/auto`, `Cloudflare/llama-3.3-70b`, `Cloudflare/gpt-oss-20b`, etc.) with automatic fallback—giving fast (~6–19s) responses with **zero API key costs** and **zero GPU requirements**.
- **How does Bulk Class Result File publishing work?**  
  A lecturer uploads one file (CSV, Excel `.xlsx`, PDF, or TXT) containing the whole class's results. `grading_server.py` extracts the document text, asks `g4f` AI to parse every student's USN, subject, assessment, score, and remarks into validated JSON, computes standing server-side, and upserts each row by `(usn, subject, assessment)`. Each student then sees only their own score and feedback in the Student Portal.
- **Why both SQLite and Supabase?**  
  SQLite (`campus360.db` and `campus360-grading.sqlite3`) enables zero-configuration deployment on any college PC, while `supabase-config.js` + `supabase-schema.sql` allow seamless scaling to cloud PostgreSQL with Row-Level Security when needed.

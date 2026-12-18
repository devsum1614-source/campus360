# CAMPUS360 — Detailed Project Information & Viva Reference

## 1. Project Overview (How to Explain It in 30 Seconds)

**CAMPUS360** is a unified, role-based smart campus and academic management portal designed for engineering colleges (aligned with **VTU 2022 Scheme**). It replaces fragmented tools (paper attendance registers, Excel mark sheets, WhatsApp notice groups, and scattered study-note links) with three connected web portals—**Admin**, **Lecturer**, and **Student**—backed by a Python + SQLite server, optional Supabase PostgreSQL cloud sync, and a **privacy-preserving local AI Grading service** powered by **Ollama (`llama3.2`)**.

---

## 2. System Architecture & Key Files

| Layer | File / Service | Port / Tech | Purpose |
| :--- | :--- | :--- | :--- |
| **Entry & Auth UI** | `campus360-login.html`, `campus360-reset-password.html` | HTML5, CSS3, Vanilla JS | Role-based login (`admin`, `lecturer`, `student`) and OTP password reset |
| **Role Portals** | `campus360-student-profile.html`, `campus360-lecturer-portal.html`, `campus360-admin-portal.html` | Glassmorphic UI, `localStorage` sync | Dedicated dashboards for each role with light/dark theme sync |
| **Unified Backend** | `campus360_server.py` | Python `ThreadingHTTPServer` (`127.0.0.1:5000`) | Serves portals, REST APIs, auth tokens, and multipart uploads (`./uploads/`) |
| **Local AI Grading API** | `grading_server.py`, `grading-portal.js` | Python (`127.0.0.1:3001`) + Ollama (`127.0.0.1:11434`) | Rubric-based AI score & feedback suggestions using local `llama3.2` |
| **Local Databases** | `campus360.db`, `campus360-grading.sqlite3` | SQLite 3 | Stores users, departments, materials, queries, audit logs, reset codes, and marks |
| **Cloud Sync (Optional)** | `supabase-config.js`, `supabase-schema.sql` | Supabase PostgreSQL + RLS + Storage | Optional cloud persistence and Row-Level Security policies |

---

## 3. Features by Portal

### Student Portal (`campus360-student-profile.html`)
- **13 tabs:**
  1. Student Profile
  2. Timetable
  3. Documents (10th / 2nd PU)
  4. Announcements
  5. Marks & Results
  6. Notes (VTU-Circle)
  7. Assignments
  8. Calendar
  9. Events
  10. Placements
  11. Queries
  12. Feedback
  13. Activity History

### Lecturer Portal (`campus360-lecturer-portal.html`)
- **10 tabs:**
  1. Lecturer Profile & Overview
  2. Assigned Students (account & doc management)
  3. Manual Attendance Marking
  4. Internal Marks & AI-Assisted Results
  5. VTU-Circle Notes Upload & Library (branch, 2022 scheme, semester, subject, module)
  6. Assignments & Submissions
  7. Announcements (publish & delete)
  8. Academic Events & Registrations
  9. Student Queries (reply & resolve)
  10. Activity History

### Admin Portal (`campus360-admin-portal.html`)
- **5 tabs:**
  1. Admin Dashboard (KPIs)
  2. Accounts (create/manage Admin, Lecturer, Student accounts)
  3. Departments (HOD & department management)
  4. Audit Logs (tamper-evident activity tracking)
  5. AI Grading & Results

---

## 4. Backend APIs & Security Design

### Authentication & Cryptography (`campus360_server.py`)
- **Password Hashing:** `PBKDF2-HMAC-SHA256` with a random 16-byte salt and `100,000` iterations.
- **Session Tokens:** Base64url-encoded JSON payload (`uid`, `role`, `email`, 7-day `exp`) signed with `HMAC-SHA256`.
- **Key Endpoints (`:5000`):**
  - `/api/health`
  - `/api/login`
  - `/api/forgot-password`
  - `/api/verify-reset-code`
  - `/api/reset-password`
  - `/api/admin/dashboard`
  - `/api/admin/users`
  - `/api/student/dashboard`
  - `/api/students`
  - `/api/materials` (`GET` / `POST` / `DELETE`)
  - `/api/submissions`
  - `/api/queries`

### Database Tables
- **`campus360.db` (SQLite):** `users`, `departments`, `materials`, `queries`, `audit_logs`, `reset_codes`.
- **`supabase-schema.sql` (Supabase PostgreSQL):** `profiles`, `departments`, `materials`, `assignments`, `announcements`, `queries`, `audit_logs` with `is_admin()` RLS policies.

---

## 5. Local AI Grading Pipeline (`grading_server.py`)

- **Endpoints (`:3001`):**
  - `/api/health`
  - `/api/grade/suggest`
  - `/api/marks` (`GET` / `POST` / `DELETE`)
  - `/api/marks/<id>/file`
- **How it works:**
  1. Lecturer or Admin enters student USN, subject code, assessment name, maximum score, rubric, and student response text.
  2. `grading_server.py` sends the prompt to local Ollama (`127.0.0.1:11434`, default model `llama3.2`).
  3. **Human-in-the-loop:** The AI only *suggests* a score and feedback. The lecturer/admin must review and explicitly publish it.
  4. **Server-side validation:** The backend validates the score range (`0` to `maxScore`) and computes standing using fixed thresholds:
     - **Distinction:** $\ge 80\%$
     - **Good:** $\ge 60\%$
     - **Needs Focus:** $< 60\%$

---

## 6. Quick Answers for Common Viva / Panel Questions

- **Why use local Ollama instead of ChatGPT/Gemini APIs?**  
  Student responses and marks are sensitive institutional data. Running `llama3.2` locally via Ollama keeps all data on-premise (`127.0.0.1`), works without internet, and eliminates recurring API token costs.

- **Why both SQLite and Supabase?**  
  SQLite (`campus360.db`) lets the college run the entire system on a single local machine with zero cloud setup, while `supabase-config.js` + `supabase-schema.sql` allow seamless scaling to cloud PostgreSQL with RLS when needed.

- **What happens if the backend server is offline?**  
  The frontend portals use `localStorage` caching (`Local Mode (Offline Sync)`) so UI state remains responsive and syncs when the API is live.

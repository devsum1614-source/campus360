# CAMPUS360 – Smart College Management System

### 🌐 Live Site (Student & Lecturer): [https://devsum1614-source.github.io/campus360/](https://devsum1614-source.github.io/campus360/)
### 🔐 Admin Portal: [https://devsum1614-source.github.io/campus360/admin/](https://devsum1614-source.github.io/campus360/admin/)

> Click the links above to open **CAMPUS360** (Student & Lecturer portals) or the dedicated **Admin Portal** directly in your browser.

---

## Overview

**CAMPUS360** is a unified, role-based smart campus and academic management portal for **Karavali Group of Colleges** (aligned with **VTU 2022 Scheme**). It brings together three dedicated web portals:

- **Student Portal** — Profile, timetable, documents, announcements, marks & results, VTU-Circle notes, assignments, calendar, events, placements, queries, feedback, and activity history.
- **Lecturer Portal** — Profile & overview, assigned students, attendance marking, internal marks & AI-assisted results, VTU-Circle notes upload, assignments & submissions, announcements, events, and student queries.
- **Admin Portal** — Dashboard KPIs, account management (Admin / Lecturer / Student), departments & HODs, audit logs, and AI grading & results.

## Tech Stack

- **Frontend:** HTML5, CSS3, Vanilla JavaScript
- **Cloud Backend (Live Site):** Supabase (Auth, PostgreSQL with RLS, Storage)
- **Local Server (Optional):** Python `campus360_server.py` + SQLite (`campus360.db`)
- **AI Grading & Bulk Result Publisher:** Python `grading_server.py` + `g4f` (`g4f-working` zero-auth providers with automatic fallback)

For detailed architecture and setup notes, see [`CAMPUS360-PROJECT-INFO.md`](CAMPUS360-PROJECT-INFO.md) and [`AI-GRADING-SETUP.md`](AI-GRADING-SETUP.md).

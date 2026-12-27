"""
CAMPUS360 Unified Backend Server & SQLite Database
- Serves all HTML portals on http://localhost:5000
- Persists Users (Admin, Lecturer, Student), Departments, VTU-Circle Notes/Materials,
  Assignments, Announcements, Queries, and Audit Logs in campus360.db (SQLite)
- Stores uploaded note files (PDF/PPT/DOCX) in ./uploads/
"""

import base64
import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import datetime
from email.parser import BytesParser
from email.policy import default as email_default
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = ROOT_DIR / "frontend"
DATABASE_DIR = ROOT_DIR / "database"
DATABASE_DIR.mkdir(exist_ok=True)
DB_PATH = DATABASE_DIR / "campus360.db"
UPLOADS_DIR = ROOT_DIR / "uploads"
UPLOADS_DIR.mkdir(exist_ok=True)

HOST = "127.0.0.1"
PORT = int(os.environ.get("CAMPUS360_PORT", "5000"))
TOKEN_SECRET = os.environ.get("CAMPUS360_SECRET", "campus360-local-dev-secret-key")
_db_lock = threading.Lock()


def now_str():
    return datetime.now().strftime("%I:%M %p • %d/%m/%Y")


def hash_password(password: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000).hex()
    return f"{salt}${digest}"


def verify_password(password: str, stored: str) -> bool:
    try:
        salt, digest = stored.split("$", 1)
        check = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100_000).hex()
        return hmac.compare_digest(check, digest)
    except Exception:
        return False


def make_token(user_id: int, role: str, email: str) -> str:
    payload = json.dumps({"uid": user_id, "role": role, "email": email, "exp": int(time.time()) + 86400 * 7})
    b64 = base64.urlsafe_b64encode(payload.encode("utf-8")).decode("ascii").rstrip("=")
    sig = hmac.new(TOKEN_SECRET.encode("utf-8"), b64.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def parse_token(token: str):
    if not token or "." not in token:
        return None
    try:
        b64, sig = token.split(".", 1)
        expected = hmac.new(TOKEN_SECRET.encode("utf-8"), b64.encode("utf-8"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected):
            return None
        padded = b64 + "=" * (-len(b64) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
        if data.get("exp", 0) < time.time():
            return None
        return data
    except Exception:
        return None


@contextmanager
def get_conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def init_db():
    with _db_lock, get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                full_name TEXT NOT NULL,
                username TEXT NOT NULL UNIQUE,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('admin', 'lecturer', 'student')),
                department TEXT DEFAULT '',
                student_id TEXT DEFAULT '',
                staff_id TEXT DEFAULT '',
                semester TEXT DEFAULT '',
                section TEXT DEFAULT '',
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS departments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                hod_name TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS materials (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                branch TEXT NOT NULL DEFAULT 'CSE-ISE',
                scheme TEXT NOT NULL DEFAULT '2022 Scheme',
                semester TEXT NOT NULL DEFAULT '3',
                subject_code TEXT NOT NULL,
                subject_name TEXT NOT NULL,
                module TEXT NOT NULL DEFAULT 'Module 1',
                doc_type TEXT NOT NULL DEFAULT 'Notes',
                title TEXT NOT NULL,
                summary TEXT DEFAULT '',
                file_path TEXT DEFAULT '',
                external_url TEXT DEFAULT '',
                file_size TEXT DEFAULT '',
                faculty_name TEXT DEFAULT 'Faculty',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS queries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                student_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
                usn TEXT DEFAULT '',
                subject TEXT NOT NULL,
                question TEXT NOT NULL,
                reply TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                action TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS reset_codes (
                email TEXT PRIMARY KEY,
                code TEXT NOT NULL,
                expires_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS timetable (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                day TEXT NOT NULL,
                time_slot TEXT NOT NULL,
                subject TEXT NOT NULL,
                faculty TEXT NOT NULL,
                room TEXT DEFAULT '',
                branch TEXT DEFAULT 'All',
                semester TEXT DEFAULT '',
                section TEXT DEFAULT 'All',
                created_by_role TEXT DEFAULT 'admin',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS announcements (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                message TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT 'circular',
                target_section TEXT DEFAULT 'All',
                authority TEXT DEFAULT 'Faculty',
                created_by_role TEXT DEFAULT 'lecturer',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                event_date TEXT NOT NULL,
                venue TEXT NOT NULL,
                category TEXT DEFAULT 'Workshop',
                description TEXT DEFAULT '',
                created_by_role TEXT DEFAULT 'lecturer',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS event_registrations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
                student_name TEXT NOT NULL,
                usn TEXT NOT NULL,
                reg_code TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(event_id, usn)
            );

            CREATE TABLE IF NOT EXISTS assignments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                subject TEXT NOT NULL,
                title TEXT NOT NULL,
                due_date TEXT DEFAULT '',
                faculty TEXT DEFAULT 'Faculty',
                file_path TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS submissions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
                usn TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'Not Submitted',
                file_path TEXT DEFAULT '',
                grade TEXT DEFAULT 'Pending',
                feedback TEXT DEFAULT '',
                updated_at TEXT NOT NULL,
                UNIQUE(assignment_id, usn)
            );

            CREATE TABLE IF NOT EXISTS attendance (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                usn TEXT NOT NULL,
                subject TEXT NOT NULL,
                date TEXT NOT NULL,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(usn, subject, date)
            );

            CREATE TABLE IF NOT EXISTS student_profiles (
                user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                usn TEXT DEFAULT '',
                roll_no TEXT DEFAULT '',
                batch TEXT DEFAULT '',
                cgpa TEXT DEFAULT '',
                mentor TEXT DEFAULT '',
                gmail TEXT DEFAULT '',
                phone TEXT DEFAULT '',
                dob TEXT DEFAULT '',
                blood_group TEXT DEFAULT '',
                guardian_name TEXT DEFAULT '',
                guardian_phone TEXT DEFAULT '',
                address TEXT DEFAULT '',
                mentor_notes TEXT DEFAULT '',
                documents_json TEXT DEFAULT '[]',
                dashboard_json TEXT DEFAULT '{}'
            );
            """
        )

        # Seed default Admin if no admin exists
        admin = conn.execute("SELECT id FROM users WHERE role = 'admin' LIMIT 1").fetchone()
        if not admin:
            conn.execute(
                """
                INSERT INTO users (full_name, username, email, password_hash, role, department, is_active, created_at)
                VALUES (?, ?, ?, ?, 'admin', 'Administration', 1, ?)
                """,
                ("Campus360 Admin", "admin", "admin@campus360.edu", hash_password("Admin@123"), now_str()),
            )
            conn.execute(
                "INSERT INTO audit_logs (actor_id, action, created_at) VALUES (NULL, ?, ?)",
                ("Initialized SQLite database & default admin (admin@campus360.edu)", now_str()),
            )
        conn.commit()


def row_to_user_dict(r):
    return {
        "id": r["id"],
        "fullName": r["full_name"],
        "username": r["username"],
        "email": r["email"],
        "role": r["role"],
        "department": r["department"] or "",
        "studentId": r["student_id"] or "",
        "staffId": r["staff_id"] or "",
        "semester": r["semester"] or "",
        "section": r["section"] or "",
        "isActive": bool(r["is_active"]),
        "createdAt": r["created_at"],
    }


def row_to_material_dict(r):
    return {
        "id": r["id"],
        "branch": r["branch"],
        "scheme": r["scheme"],
        "sem": r["semester"],
        "subject": r["subject_code"],
        "subjectName": r["subject_name"],
        "module": r["module"],
        "doc_type": r["doc_type"],
        "title": r["title"],
        "summary": r["summary"] or "",
        "file_path": r["file_path"] or "",
        "externalUrl": r["external_url"] or "",
        "size": r["file_size"] or "",
        "faculty": r["faculty_name"] or "Faculty",
        "createdAt": r["created_at"],
    }


def row_to_timetable_dict(r):
    return {
        "id": r["id"],
        "day": r["day"],
        "time": r["time_slot"],
        "subject": r["subject"],
        "faculty": r["faculty"],
        "room": r["room"] or "",
        "branch": r["branch"] or "All",
        "semester": r["semester"] or "",
        "section": r["section"] or "All",
        "createdByRole": r["created_by_role"] or "admin",
        "createdAt": r["created_at"],
    }


def row_to_announcement_dict(r):
    return {
        "id": r["id"],
        "title": r["title"],
        "message": r["message"],
        "category": r["category"] or "circular",
        "target_section": r["target_section"] or "All",
        "authority": r["authority"] or "Faculty",
        "createdByRole": r["created_by_role"] or "lecturer",
        "created_at": r["created_at"],
    }


def row_to_event_dict(r, reg_map=None, reg_counts=None):
    eid = r["id"]
    reg = reg_map.get(eid) if reg_map else None
    return {
        "id": eid,
        "title": r["title"],
        "event_date": r["event_date"],
        "date": r["event_date"],
        "venue": r["venue"],
        "category": r["category"] or "Workshop",
        "description": r["description"] or "",
        "createdByRole": r["created_by_role"] or "lecturer",
        "created_at": r["created_at"],
        "registered": bool(reg),
        "regCode": reg["reg_code"] if reg else "",
        "registrationCount": reg_counts.get(eid, 0) if reg_counts else 0,
    }


def build_timetable_by_day(rows):
    days = {"Mon": [], "Tue": [], "Wed": [], "Thu": [], "Fri": [], "Sat": []}
    for r in rows:
        item = row_to_timetable_dict(r)
        if item["day"] in days:
            days[item["day"]].append(item)
    return days


def log_audit(conn, actor_id, action: str):
    conn.execute(
        "INSERT INTO audit_logs (actor_id, action, created_at) VALUES (?, ?, ?)",
        (actor_id, action, now_str()),
    )


class Campus360Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass  # Keep terminal output clean

    def _send_cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")

    def _send_json(self, status: int, data):
        body = json.dumps(data).encode("utf-8")
        self.send_response(status)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def _read_fields_and_file(self):
        ctype = self.headers.get("Content-Type", "")
        fields = {}
        saved_file_name = ""
        saved_url = ""
        saved_size = ""

        if "multipart/form-data" in ctype:
            length = int(self.headers.get("Content-Length", "0") or 0)
            raw_body = self.rfile.read(length)
            msg = BytesParser(policy=email_default).parsebytes(
                f"Content-Type: {ctype}\r\nMIME-Version: 1.0\r\n\r\n".encode("utf-8") + raw_body
            )
            for part in msg.iter_parts():
                name = part.get_param("name", header="content-disposition")
                filename = part.get_filename()
                if filename:
                    safe = f"{int(time.time())}_{re.sub(r'[^a-zA-Z0-9._-]', '_', filename)}"
                    content = part.get_payload(decode=True) or b""
                    (UPLOADS_DIR / safe).write_bytes(content)
                    saved_file_name = filename
                    saved_url = f"/uploads/{safe}"
                    saved_size = f"{max(1, round(len(content) / 1024))} KB"
                elif name:
                    fields[name] = part.get_content().strip()
        else:
            fields = self._read_json()

        return fields, saved_file_name, saved_url, saved_size

    def _auth_user(self):
        auth = self.headers.get("Authorization", "")
        token = auth.replace("Bearer ", "").strip() if auth.startswith("Bearer ") else ""
        claims = parse_token(token)
        if not claims:
            return None
        with _db_lock, get_conn() as conn:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (claims["uid"],)).fetchone()
            if not row or not row["is_active"]:
                return None
            return row

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors_headers()
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/api/health":
            self._send_json(200, {"ok": True, "database": str(DB_PATH.name)})
            return

        if path == "/api/admin/dashboard":
            user = self._auth_user()
            if not user or user["role"] != "admin":
                self._send_json(401, {"message": "Admin authentication required"})
                return
            with _db_lock, get_conn() as conn:
                users = [row_to_user_dict(r) for r in conn.execute("SELECT * FROM users ORDER BY id DESC").fetchall()]
                depts = [
                    {"id": r["id"], "name": r["name"], "hod": r["hod_name"]}
                    for r in conn.execute("SELECT * FROM departments ORDER BY name ASC").fetchall()
                ]
                logs = [
                    {"id": r["id"], "action": r["action"], "actor": "admin", "createdAt": r["created_at"], "time": r["created_at"]}
                    for r in conn.execute("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100").fetchall()
                ]
                self._send_json(
                    200,
                    {
                        "admin": row_to_user_dict(user),
                        "users": users,
                        "departments": depts,
                        "auditLogs": logs,
                    },
                )
            return

        if path == "/api/admin/departments":
            with _db_lock, get_conn() as conn:
                depts = [
                    {"id": r["id"], "name": r["name"], "hod": r["hod_name"]}
                    for r in conn.execute("SELECT * FROM departments ORDER BY name ASC").fetchall()
                ]
            self._send_json(200, {"departments": depts})
            return

        if path == "/api/timetable":
            day_filter = (qs.get("day", [""])[0] or "").strip()
            with _db_lock, get_conn() as conn:
                if day_filter:
                    rows = conn.execute("SELECT * FROM timetable WHERE day = ? ORDER BY id ASC", (day_filter,)).fetchall()
                else:
                    rows = conn.execute("SELECT * FROM timetable ORDER BY id ASC").fetchall()
                slots = [row_to_timetable_dict(r) for r in rows]
                self._send_json(200, {"slots": slots, "byDay": build_timetable_by_day(rows)})
            return

        if path == "/api/announcements":
            with _db_lock, get_conn() as conn:
                rows = conn.execute("SELECT * FROM announcements ORDER BY id DESC").fetchall()
                self._send_json(200, [row_to_announcement_dict(r) for r in rows])
            return

        if path == "/api/events":
            usn = (qs.get("usn", [""])[0] or "").strip().upper()
            with _db_lock, get_conn() as conn:
                rows = conn.execute("SELECT * FROM events ORDER BY id DESC").fetchall()
                counts = {
                    r["event_id"]: r["cnt"]
                    for r in conn.execute("SELECT event_id, COUNT(*) AS cnt FROM event_registrations GROUP BY event_id").fetchall()
                }
                reg_map = {}
                if usn:
                    for r in conn.execute("SELECT * FROM event_registrations WHERE upper(usn) = ?", (usn,)).fetchall():
                        reg_map[r["event_id"]] = r
                self._send_json(200, [row_to_event_dict(r, reg_map=reg_map, reg_counts=counts) for r in rows])
            return

        m_evt_regs = re.fullmatch(r"/api/events/(\d+)/registrations", path)
        if m_evt_regs:
            eid = int(m_evt_regs.group(1))
            with _db_lock, get_conn() as conn:
                rows = conn.execute(
                    "SELECT id, event_id, student_name, usn, reg_code, created_at FROM event_registrations WHERE event_id = ? ORDER BY id DESC",
                    (eid,),
                ).fetchall()
                self._send_json(200, [dict(r) for r in rows])
            return

        if path == "/api/materials":
            with _db_lock, get_conn() as conn:
                rows = conn.execute("SELECT * FROM materials ORDER BY id DESC").fetchall()
                self._send_json(200, {"materials": [row_to_material_dict(r) for r in rows]})
            return

        if path == "/api/assignments":
            with _db_lock, get_conn() as conn:
                rows = conn.execute("SELECT * FROM assignments ORDER BY id DESC").fetchall()
                subs = conn.execute("SELECT * FROM submissions ORDER BY id DESC").fetchall()
                self._send_json(
                    200,
                    {
                        "assignments": [dict(r) for r in rows],
                        "submissions": [dict(r) for r in subs],
                    },
                )
            return

        if path == "/api/attendance":
            with _db_lock, get_conn() as conn:
                rows = conn.execute("SELECT * FROM attendance ORDER BY id DESC LIMIT 200").fetchall()
                self._send_json(200, [dict(r) for r in rows])
            return

        if path == "/api/students":
            search = (qs.get("search", [""])[0] or "").strip().lower()
            branch = (qs.get("branch", [""])[0] or "").strip().lower()
            section = (qs.get("section", [""])[0] or "").strip().lower()
            with _db_lock, get_conn() as conn:
                rows = conn.execute(
                    """
                    SELECT u.*, sp.roll_no, sp.batch, sp.cgpa, sp.mentor, sp.gmail, sp.phone,
                           sp.dob, sp.blood_group, sp.guardian_name, sp.guardian_phone, sp.address,
                           sp.mentor_notes, sp.documents_json
                    FROM users u
                    LEFT JOIN student_profiles sp ON sp.user_id = u.id
                    WHERE u.role = 'student' AND u.is_active = 1
                    ORDER BY u.id DESC
                    """
                ).fetchall()
                result = []
                for r in rows:
                    usn = r["student_id"] or r["username"]
                    st_branch = r["department"] or "CSE-ISE"
                    st_sec = r["section"] or "A"
                    if search and search not in usn.lower() and search not in r["full_name"].lower():
                        continue
                    if branch and st_branch.lower() != branch:
                        continue
                    if section and st_sec.lower() != section:
                        continue
                    try:
                        docs = json.loads(r["documents_json"] or "[]")
                    except Exception:
                        docs = []
                    result.append(
                        {
                            "id": r["id"],
                            "usn": usn,
                            "name": r["full_name"],
                            "email": r["email"],
                            "gmail": r["gmail"] or "",
                            "branch": st_branch,
                            "semester": r["semester"] or "3",
                            "section": st_sec,
                            "rollNo": r["roll_no"] or "",
                            "batch": r["batch"] or "",
                            "cgpa": r["cgpa"] or "",
                            "mentor": r["mentor"] or "",
                            "phone": r["phone"] or "",
                            "dob": r["dob"] or "",
                            "bloodGroup": r["blood_group"] or "",
                            "guardianName": r["guardian_name"] or "",
                            "guardianPhone": r["guardian_phone"] or "",
                            "address": r["address"] or "",
                            "mentor_notes": r["mentor_notes"] or "",
                            "documents": docs,
                        }
                    )
                self._send_json(200, result)
            return

        if path == "/api/submissions":
            with _db_lock, get_conn() as conn:
                rows = conn.execute(
                    """
                    SELECT s.*, a.title AS assignment_title, a.subject AS subject
                    FROM submissions s
                    LEFT JOIN assignments a ON a.id = s.assignment_id
                    ORDER BY s.id DESC
                    """
                ).fetchall()
                self._send_json(200, [dict(r) for r in rows])
            return

        if path == "/api/student/dashboard":
            user = self._auth_user()
            if not user:
                self._send_json(401, {"message": "Authentication required"})
                return
            usn = (user["student_id"] or user["username"] or "").strip().upper()
            with _db_lock, get_conn() as conn:
                sp = conn.execute("SELECT * FROM student_profiles WHERE user_id = ?", (user["id"],)).fetchone()
                saved_dash = {}
                if sp and sp["dashboard_json"]:
                    try:
                        saved_dash = json.loads(sp["dashboard_json"])
                    except Exception:
                        saved_dash = {}

                mats = [row_to_material_dict(r) for r in conn.execute("SELECT * FROM materials ORDER BY id DESC").fetchall()]
                tt_rows = conn.execute("SELECT * FROM timetable ORDER BY id ASC").fetchall()
                anns = [row_to_announcement_dict(r) for r in conn.execute("SELECT * FROM announcements ORDER BY id DESC").fetchall()]
                evt_rows = conn.execute("SELECT * FROM events ORDER BY id DESC").fetchall()
                counts = {
                    r["event_id"]: r["cnt"]
                    for r in conn.execute("SELECT event_id, COUNT(*) AS cnt FROM event_registrations GROUP BY event_id").fetchall()
                }
                reg_map = {}
                if usn:
                    for r in conn.execute("SELECT * FROM event_registrations WHERE upper(usn) = ?", (usn,)).fetchall():
                        reg_map[r["event_id"]] = r
                evts = [row_to_event_dict(r, reg_map=reg_map, reg_counts=counts) for r in evt_rows]
                asg_rows = [dict(r) for r in conn.execute("SELECT * FROM assignments ORDER BY id DESC").fetchall()]
                sub_rows = [
                    dict(r)
                    for r in conn.execute(
                        "SELECT * FROM submissions WHERE upper(usn) = ? ORDER BY id DESC", (usn,)
                    ).fetchall()
                ]
                q_rows = [
                    {
                        "id": r["id"],
                        "usn": r["usn"],
                        "subject": r["subject"],
                        "question": r["question"],
                        "reply": r["reply"],
                        "createdAt": r["created_at"],
                    }
                    for r in conn.execute(
                        "SELECT * FROM queries WHERE upper(usn) = ? ORDER BY id DESC", (usn,)
                    ).fetchall()
                ]

                profile = {
                    "fullName": user["full_name"],
                    "usn": user["student_id"] or user["username"],
                    "program": user["department"],
                    "semester": user["semester"],
                    "section": user["section"],
                }
                if sp:
                    profile.update(
                        {
                            "rollNo": sp["roll_no"] or "",
                            "batch": sp["batch"] or "",
                            "cgpa": sp["cgpa"] or "",
                            "mentor": sp["mentor"] or "",
                            "phone": sp["phone"] or "",
                            "dob": sp["dob"] or "",
                            "bloodGroup": sp["blood_group"] or "",
                            "guardianName": sp["guardian_name"] or "",
                            "guardianPhone": sp["guardian_phone"] or "",
                            "address": sp["address"] or "",
                        }
                    )

                dashboard_state = {
                    **saved_dash,
                    "notes": mats,
                    "timetable": build_timetable_by_day(tt_rows),
                    "announcements": anns,
                    "events": evts,
                    "assignmentsRaw": asg_rows,
                    "submissionsRaw": sub_rows,
                    "queries": q_rows,
                }

                self._send_json(
                    200,
                    {
                        "email": user["email"],
                        "gmail": (sp["gmail"] if sp else "") or user["email"],
                        "profile": profile,
                        "dashboardState": dashboard_state,
                    },
                )
            return

        if path == "/api/queries":
            with _db_lock, get_conn() as conn:
                rows = conn.execute("SELECT * FROM queries ORDER BY id DESC").fetchall()
                self._send_json(
                    200,
                    [
                        {
                            "id": r["id"],
                            "usn": r["usn"],
                            "subject": r["subject"],
                            "question": r["question"],
                            "reply": r["reply"],
                            "createdAt": r["created_at"],
                        }
                        for r in rows
                    ],
                )
            return

        # Serve static files (HTML, JS from frontend/, and uploaded files from uploads/)
        rel = path.lstrip("/") or "campus360-login.html"
        if rel.startswith("uploads/"):
            target = (UPLOADS_DIR / rel[len("uploads/"):]).resolve()
            if not str(target).startswith(str(UPLOADS_DIR.resolve())) or not target.is_file():
                self.send_error(404, "File not found")
                return
        else:
            target = (FRONTEND_DIR / rel).resolve()
            if not str(target).startswith(str(FRONTEND_DIR.resolve())) or not target.is_file():
                self.send_error(404, "File not found")
                return

        ctype, _ = mimetypes.guess_type(str(target))
        data = target.read_bytes()
        self.send_response(200)
        self._send_cors_headers()
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        path = urlparse(self.path).path

        if path == "/api/login":
            data = self._read_json()
            ident = (data.get("email") or "").strip().lower()
            password = data.get("password") or ""
            role = (data.get("role") or "").strip().lower()

            with _db_lock, get_conn() as conn:
                row = conn.execute(
                    """
                    SELECT * FROM users
                    WHERE lower(email) = ? OR lower(username) = ? OR lower(student_id) = ? OR lower(staff_id) = ?
                    LIMIT 1
                    """,
                    (ident, ident, ident, ident),
                ).fetchone()

            if not row or not verify_password(password, row["password_hash"]):
                self._send_json(401, {"message": "Invalid credentials."})
                return
            if not row["is_active"]:
                self._send_json(403, {"message": "Account is deactivated. Contact Admin."})
                return
            if role and row["role"] != role:
                self._send_json(403, {"message": f"Account belongs to '{row['role']}' portal, not '{role}'."})
                return

            token = make_token(row["id"], row["role"], row["email"])
            self._send_json(
                200,
                {
                    "token": token,
                    "role": row["role"],
                    "user": row_to_user_dict(row),
                    "message": f"Signed in as {row['full_name']} ({row['role']}).",
                },
            )
            return

        if path == "/api/admin/users":
            admin = self._auth_user()
            if not admin or admin["role"] != "admin":
                self._send_json(401, {"message": "Admin authentication required"})
                return
            d = self._read_json()
            full_name = (d.get("fullName") or "").strip()
            username = (d.get("username") or "").strip()
            email = (d.get("email") or "").strip().lower()
            password = d.get("password") or ""
            role = (d.get("role") or "student").strip().lower()
            if not full_name or not username or not email or len(password) < 8:
                self._send_json(400, {"message": "Full name, username, email, and 8+ char password required."})
                return
            try:
                with _db_lock, get_conn() as conn:
                    cur = conn.execute(
                        """
                        INSERT INTO users (full_name, username, email, password_hash, role, department, student_id, staff_id, semester, section, is_active, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
                        """,
                        (
                            full_name,
                            username,
                            email,
                            hash_password(password),
                            role,
                            d.get("department", ""),
                            d.get("studentId", ""),
                            d.get("staffId", ""),
                            d.get("semester", ""),
                            d.get("section", ""),
                            now_str(),
                        ),
                    )
                    log_audit(conn, admin["id"], f"Created {role} account: {username} ({email})")
                    row = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
                    conn.commit()
                self._send_json(201, {"user": row_to_user_dict(row)})
            except sqlite3.IntegrityError as exc:
                self._send_json(409, {"message": f"Username or email already exists ({exc})."})
            return

        if path == "/api/admin/departments":
            admin = self._auth_user()
            if not admin or admin["role"] != "admin":
                self._send_json(401, {"message": "Admin authentication required"})
                return
            d = self._read_json()
            name = (d.get("name") or "").strip()
            hod = (d.get("hod") or "").strip()
            if not name:
                self._send_json(400, {"message": "Department name is required."})
                return
            try:
                with _db_lock, get_conn() as conn:
                    cur = conn.execute(
                        "INSERT INTO departments (name, hod_name, created_at) VALUES (?, ?, ?)",
                        (name, hod, now_str()),
                    )
                    log_audit(conn, admin["id"], f"Added department: {name}")
                    row = conn.execute("SELECT * FROM departments WHERE id = ?", (cur.lastrowid,)).fetchone()
                    conn.commit()
                self._send_json(201, {"department": {"id": row["id"], "name": row["name"], "hod": row["hod_name"]}})
            except sqlite3.IntegrityError:
                self._send_json(409, {"message": "Department already exists."})
            return

        m_toggle = re.fullmatch(r"/api/admin/users/(\d+)/toggle", path)
        if m_toggle:
            admin = self._auth_user()
            if not admin or admin["role"] != "admin":
                self._send_json(401, {"message": "Admin authentication required"})
                return
            uid = int(m_toggle.group(1))
            with _db_lock, get_conn() as conn:
                row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
                if not row:
                    self._send_json(404, {"message": "User not found"})
                    return
                new_val = 0 if row["is_active"] else 1
                conn.execute("UPDATE users SET is_active = ? WHERE id = ?", (new_val, uid))
                log_audit(conn, admin["id"], f"{'Activated' if new_val else 'Deactivated'} account: {row['username']}")
                conn.commit()
            self._send_json(200, {"isActive": bool(new_val)})
            return

        if path == "/api/timetable":
            d = self._read_json()
            day = (d.get("day") or "").strip().capitalize()[:3]
            time_slot = (d.get("time") or d.get("time_slot") or "").strip()
            subject = (d.get("subject") or "").strip()
            faculty = (d.get("faculty") or "").strip()
            room = (d.get("room") or "").strip()
            if day not in {"Mon", "Tue", "Wed", "Thu", "Fri", "Sat"} or not time_slot or not subject or not faculty:
                self._send_json(400, {"message": "Valid day (Mon-Sat), time, subject, and faculty are required."})
                return
            user = self._auth_user()
            role_label = (d.get("createdByRole") or (user["role"] if user else "lecturer")).strip().lower()
            with _db_lock, get_conn() as conn:
                cur = conn.execute(
                    """
                    INSERT INTO timetable (day, time_slot, subject, faculty, room, branch, semester, section, created_by_role, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        day,
                        time_slot,
                        subject,
                        faculty,
                        room,
                        (d.get("branch") or "All").strip(),
                        str(d.get("semester") or "").strip(),
                        (d.get("section") or "All").strip(),
                        role_label,
                        now_str(),
                    ),
                )
                log_audit(conn, user["id"] if user else None, f"Published timetable slot ({day} {time_slot}): {subject} by {role_label}")
                row = conn.execute("SELECT * FROM timetable WHERE id = ?", (cur.lastrowid,)).fetchone()
                conn.commit()
            self._send_json(201, {"id": row["id"], "slot": row_to_timetable_dict(row)})
            return

        if path == "/api/announcements":
            d = self._read_json()
            title = (d.get("title") or "").strip()
            message = (d.get("message") or d.get("body") or "").strip()
            if not title or not message:
                self._send_json(400, {"message": "Announcement title and message are required."})
                return
            user = self._auth_user()
            role_label = (d.get("createdByRole") or (user["role"] if user else "lecturer")).strip().lower()
            authority = (d.get("authority") or (user["full_name"] if user else ("Admin Office" if role_label == "admin" else "Faculty"))).strip()
            category = (d.get("category") or "circular").strip().lower()
            target_section = (d.get("target_section") or "All").strip()
            with _db_lock, get_conn() as conn:
                cur = conn.execute(
                    """
                    INSERT INTO announcements (title, message, category, target_section, authority, created_by_role, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (title, message, category, target_section, authority, role_label, datetime.now().isoformat()),
                )
                log_audit(conn, user["id"] if user else None, f"Published announcement \"{title}\" ({role_label})")
                row = conn.execute("SELECT * FROM announcements WHERE id = ?", (cur.lastrowid,)).fetchone()
                conn.commit()
            self._send_json(201, {"id": row["id"], "announcement": row_to_announcement_dict(row)})
            return

        if path == "/api/events":
            d = self._read_json()
            title = (d.get("title") or "").strip()
            event_date = (d.get("event_date") or d.get("date") or "").strip()
            venue = (d.get("venue") or "").strip()
            if not title or not event_date or not venue:
                self._send_json(400, {"message": "Event title, date, and venue are required."})
                return
            user = self._auth_user()
            role_label = (d.get("createdByRole") or (user["role"] if user else "lecturer")).strip().lower()
            category = (d.get("category") or "Academic Event").strip()
            description = (d.get("description") or "").strip()
            with _db_lock, get_conn() as conn:
                cur = conn.execute(
                    """
                    INSERT INTO events (title, event_date, venue, category, description, created_by_role, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (title, event_date, venue, category, description, role_label, now_str()),
                )
                log_audit(conn, user["id"] if user else None, f"Created event \"{title}\" on {event_date} ({role_label})")
                row = conn.execute("SELECT * FROM events WHERE id = ?", (cur.lastrowid,)).fetchone()
                conn.commit()
            self._send_json(201, {"id": row["id"], "event": row_to_event_dict(row)})
            return

        m_evt_reg = re.fullmatch(r"/api/events/(\d+)/register", path)
        if m_evt_reg:
            eid = int(m_evt_reg.group(1))
            d = self._read_json()
            user = self._auth_user()
            usn = (d.get("usn") or (user["student_id"] or user["username"] if user else "")).strip().upper()
            student_name = (d.get("studentName") or d.get("student_name") or (user["full_name"] if user else "Student")).strip()
            if not usn:
                self._send_json(400, {"message": "Student USN is required to register."})
                return
            with _db_lock, get_conn() as conn:
                ev = conn.execute("SELECT id FROM events WHERE id = ?", (eid,)).fetchone()
                if not ev:
                    self._send_json(404, {"message": "Event not found."})
                    return
                existing = conn.execute(
                    "SELECT * FROM event_registrations WHERE event_id = ? AND upper(usn) = ?",
                    (eid, usn),
                ).fetchone()
                if existing:
                    conn.execute("DELETE FROM event_registrations WHERE id = ?", (existing["id"],))
                    registered = False
                    reg_code = ""
                else:
                    reg_code = f"KGC-EVT-{secrets.randbelow(900) + 100}"
                    conn.execute(
                        "INSERT INTO event_registrations (event_id, student_name, usn, reg_code, created_at) VALUES (?, ?, ?, ?, ?)",
                        (eid, student_name, usn, reg_code, now_str()),
                    )
                    registered = True
                cnt = conn.execute(
                    "SELECT COUNT(*) AS cnt FROM event_registrations WHERE event_id = ?", (eid,)
                ).fetchone()["cnt"]
                conn.commit()
            self._send_json(200, {"registered": registered, "regCode": reg_code, "registrationCount": cnt})
            return

        if path == "/api/materials":
            fields, saved_file_name, saved_url, saved_size = self._read_fields_and_file()
            subject = (fields.get("subject") or "SUBJ").strip().upper()
            subject_name = (fields.get("subjectName") or subject).strip()
            title = (fields.get("title") or f"{subject} Notes").strip()
            user = self._auth_user()
            with _db_lock, get_conn() as conn:
                cur = conn.execute(
                    """
                    INSERT INTO materials (uploaded_by, branch, scheme, semester, subject_code, subject_name, module, doc_type, title, summary, file_path, external_url, file_size, faculty_name, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        user["id"] if user else None,
                        fields.get("branch", "CSE-ISE"),
                        fields.get("scheme", "2022 Scheme"),
                        str(fields.get("sem", "3")),
                        subject,
                        subject_name,
                        fields.get("module", "Module 1"),
                        fields.get("doc_type", "Notes"),
                        title,
                        fields.get("summary", ""),
                        saved_file_name or fields.get("file_path", f"{subject}_Notes.pdf"),
                        saved_url or fields.get("externalUrl", ""),
                        saved_size or fields.get("size", "PDF"),
                        fields.get("faculty", user["full_name"] if user else "Faculty"),
                        now_str(),
                    ),
                )
                row = conn.execute("SELECT * FROM materials WHERE id = ?", (cur.lastrowid,)).fetchone()
                conn.commit()
            self._send_json(201, {"id": row["id"], "file_path": row["file_path"], "externalUrl": row["external_url"], "material": row_to_material_dict(row)})
            return

        if path == "/api/assignments":
            fields, saved_file_name, _, _ = self._read_fields_and_file()
            subject = (fields.get("subject") or "").strip().upper()
            title = (fields.get("title") or "").strip()
            due_date = (fields.get("due_date") or "").strip()
            if not subject or not title:
                self._send_json(400, {"message": "Subject and title are required."})
                return
            user = self._auth_user()
            faculty = (fields.get("faculty") or (user["full_name"] if user else "Faculty")).strip()
            with _db_lock, get_conn() as conn:
                cur = conn.execute(
                    "INSERT INTO assignments (subject, title, due_date, faculty, file_path, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (subject, title, due_date, faculty, saved_file_name or fields.get("file_path", ""), now_str()),
                )
                row = conn.execute("SELECT * FROM assignments WHERE id = ?", (cur.lastrowid,)).fetchone()
                conn.commit()
            self._send_json(201, {"id": row["id"], "assignment": dict(row)})
            return

        if path == "/api/submissions":
            d = self._read_json()
            assignment_id = int(d.get("assignment_id") or 0)
            usn = (d.get("usn") or "").strip().upper()
            status = (d.get("status") or "Submitted").strip()
            grade = (d.get("grade") or "Pending").strip()
            feedback = (d.get("feedback") or "").strip()
            if not assignment_id or not usn:
                self._send_json(400, {"message": "assignment_id and usn are required."})
                return
            with _db_lock, get_conn() as conn:
                conn.execute(
                    """
                    INSERT INTO submissions (assignment_id, usn, status, grade, feedback, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(assignment_id, usn) DO UPDATE SET
                        status = excluded.status,
                        grade = excluded.grade,
                        feedback = excluded.feedback,
                        updated_at = excluded.updated_at
                    """,
                    (assignment_id, usn, status, grade, feedback, now_str()),
                )
                row = conn.execute(
                    "SELECT * FROM submissions WHERE assignment_id = ? AND usn = ?",
                    (assignment_id, usn),
                ).fetchone()
                conn.commit()
            self._send_json(200, {"submission": dict(row)})
            return

        if path == "/api/attendance":
            d = self._read_json()
            usn = (d.get("usn") or "").strip().upper()
            subject = (d.get("subject") or "").strip().upper()
            date = (d.get("date") or "").strip()
            status = (d.get("status") or "Present").strip()
            if not usn or not subject or not date:
                self._send_json(400, {"message": "USN, subject, and date are required."})
                return
            with _db_lock, get_conn() as conn:
                conn.execute(
                    """
                    INSERT INTO attendance (usn, subject, date, status, created_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(usn, subject, date) DO UPDATE SET
                        status = excluded.status,
                        created_at = excluded.created_at
                    """,
                    (usn, subject, date, status, now_str()),
                )
                conn.commit()
            self._send_json(200, {"ok": True, "message": "Attendance saved"})
            return

        if path == "/api/students":
            d = self._read_json()
            usn = (d.get("usn") or "").strip().upper()
            name = (d.get("name") or d.get("fullName") or "").strip()
            email = (d.get("email") or "").strip().lower()
            password = d.get("password") or "campus360@123"
            if not usn or not name or not email:
                self._send_json(400, {"message": "USN, name, and email are required."})
                return
            try:
                with _db_lock, get_conn() as conn:
                    cur = conn.execute(
                        """
                        INSERT INTO users (full_name, username, email, password_hash, role, department, student_id, staff_id, semester, section, is_active, created_at)
                        VALUES (?, ?, ?, ?, 'student', ?, ?, '', ?, ?, 1, ?)
                        """,
                        (
                            name,
                            usn.lower(),
                            email,
                            hash_password(password),
                            d.get("branch", "CSE-ISE"),
                            usn,
                            str(d.get("semester", "5")),
                            d.get("section", "A"),
                            now_str(),
                        ),
                    )
                    uid = cur.lastrowid
                    conn.execute(
                        """
                        INSERT INTO student_profiles (user_id, usn, roll_no, batch, cgpa, gmail, phone, dob, blood_group, guardian_name, guardian_phone, address, mentor_notes)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            uid,
                            usn,
                            d.get("rollNo", ""),
                            d.get("batch", ""),
                            d.get("cgpa", ""),
                            d.get("gmail", ""),
                            d.get("phone", ""),
                            d.get("dob", ""),
                            d.get("bloodGroup", ""),
                            d.get("guardianName", ""),
                            d.get("guardianPhone", ""),
                            d.get("address", ""),
                            d.get("mentor_notes", ""),
                        ),
                    )
                    conn.commit()
                self._send_json(201, {"ok": True, "id": uid, "usn": usn})
            except sqlite3.IntegrityError as exc:
                self._send_json(409, {"message": f"Student already exists ({exc})."})
            return

        if path == "/api/queries":
            d = self._read_json()
            user = self._auth_user()
            usn = (d.get("usn") or (user["student_id"] or user["username"] if user else "STUDENT")).strip().upper()
            subject = (d.get("subject") or "General").strip()
            question = (d.get("question") or "").strip()
            if not question:
                self._send_json(400, {"message": "Question is required."})
                return
            with _db_lock, get_conn() as conn:
                cur = conn.execute(
                    "INSERT INTO queries (student_id, usn, subject, question, reply, created_at) VALUES (?, ?, ?, ?, '', ?)",
                    (user["id"] if user else None, usn, subject, question, now_str()),
                )
                row = conn.execute("SELECT * FROM queries WHERE id = ?", (cur.lastrowid,)).fetchone()
                conn.commit()
            self._send_json(
                201,
                {
                    "id": row["id"],
                    "usn": row["usn"],
                    "subject": row["subject"],
                    "question": row["question"],
                    "reply": row["reply"],
                    "createdAt": row["created_at"],
                },
            )
            return

        m_q_reply = re.fullmatch(r"/api/queries/(\d+)/reply", path)
        if m_q_reply:
            qid = int(m_q_reply.group(1))
            d = self._read_json()
            reply = (d.get("reply") or "").strip()
            if not reply:
                self._send_json(400, {"message": "Reply is required."})
                return
            with _db_lock, get_conn() as conn:
                row = conn.execute("SELECT id FROM queries WHERE id = ?", (qid,)).fetchone()
                if not row:
                    self._send_json(404, {"message": "Query not found."})
                    return
                conn.execute("UPDATE queries SET reply = ? WHERE id = ?", (reply, qid))
                conn.commit()
            self._send_json(200, {"ok": True, "reply": reply})
            return

        if path == "/api/forgot-password":
            d = self._read_json()
            email = (d.get("email") or "").strip().lower()
            code = f"{secrets.randbelow(900000) + 100000}"
            with _db_lock, get_conn() as conn:
                conn.execute(
                    "INSERT OR REPLACE INTO reset_codes (email, code, expires_at) VALUES (?, ?, ?)",
                    (email, code, int(time.time()) + 600),
                )
                conn.commit()
            self._send_json(200, {"message": f"Demo reset code generated: {code}", "demoCode": code})
            return

        if path == "/api/verify-reset-code":
            d = self._read_json()
            email = (d.get("email") or "").strip().lower()
            code = (d.get("code") or "").strip()
            with _db_lock, get_conn() as conn:
                row = conn.execute("SELECT * FROM reset_codes WHERE email = ?", (email,)).fetchone()
            if not row or row["code"] != code or row["expires_at"] < time.time():
                self._send_json(400, {"message": "Invalid or expired code."})
                return
            self._send_json(200, {"message": "Code verified."})
            return

        if path == "/api/reset-password":
            d = self._read_json()
            email = (d.get("email") or "").strip().lower()
            new_pw = d.get("newPassword") or d.get("password") or ""
            if len(new_pw) < 8:
                self._send_json(400, {"message": "Password must be at least 8 characters."})
                return
            with _db_lock, get_conn() as conn:
                conn.execute("UPDATE users SET password_hash = ? WHERE lower(email) = ?", (hash_password(new_pw), email))
                conn.execute("DELETE FROM reset_codes WHERE email = ?", (email,))
                conn.commit()
            self._send_json(200, {"message": "Password updated successfully."})
            return

        self._send_json(404, {"message": "Endpoint not found"})

    def do_PUT(self):
        path = urlparse(self.path).path

        if path == "/api/student/dashboard":
            user = self._auth_user()
            if not user:
                self._send_json(401, {"message": "Authentication required"})
                return
            d = self._read_json()
            dash = d.get("dashboardState") or {}
            # Persist personal student fields (documents, notifications, activity, placements)
            persisted = {
                k: dash[k]
                for k in ("documents", "placements", "notifications", "activity")
                if k in dash
            }
            with _db_lock, get_conn() as conn:
                conn.execute(
                    """
                    INSERT INTO student_profiles (user_id, usn, dashboard_json)
                    VALUES (?, ?, ?)
                    ON CONFLICT(user_id) DO UPDATE SET dashboard_json = excluded.dashboard_json
                    """,
                    (user["id"], user["student_id"] or user["username"], json.dumps(persisted)),
                )
                conn.commit()
            self._send_json(200, {"ok": True})
            return

        m_user = re.fullmatch(r"/api/admin/users/(\d+)", path)
        if m_user:
            admin = self._auth_user()
            if not admin or admin["role"] != "admin":
                self._send_json(401, {"message": "Admin authentication required"})
                return
            uid = int(m_user.group(1))
            d = self._read_json()
            with _db_lock, get_conn() as conn:
                conn.execute(
                    """
                    UPDATE users SET full_name=?, username=?, email=?, role=?, department=?, student_id=?, staff_id=?, semester=?, section=?
                    WHERE id=?
                    """,
                    (
                        d.get("fullName", ""),
                        d.get("username", ""),
                        (d.get("email") or "").lower(),
                        d.get("role", "student"),
                        d.get("department", ""),
                        d.get("studentId", ""),
                        d.get("staffId", ""),
                        d.get("semester", ""),
                        d.get("section", ""),
                        uid,
                    ),
                )
                if d.get("password") and len(d["password"]) >= 8:
                    conn.execute("UPDATE users SET password_hash=? WHERE id=?", (hash_password(d["password"]), uid))
                conn.commit()
            self._send_json(200, {"ok": True})
            return
        self._send_json(404, {"message": "Endpoint not found"})

    def do_PATCH(self):
        path = urlparse(self.path).path

        m_sub = re.fullmatch(r"/api/submissions/(\d+)", path)
        if m_sub:
            sid = int(m_sub.group(1))
            d = self._read_json()
            with _db_lock, get_conn() as conn:
                row = conn.execute("SELECT * FROM submissions WHERE id = ?", (sid,)).fetchone()
                if not row:
                    self._send_json(404, {"message": "Submission not found"})
                    return
                conn.execute(
                    "UPDATE submissions SET status=?, grade=?, feedback=?, updated_at=? WHERE id=?",
                    (
                        d.get("status", row["status"]),
                        d.get("grade", row["grade"]),
                        d.get("feedback", row["feedback"]),
                        now_str(),
                        sid,
                    ),
                )
                conn.commit()
            self._send_json(200, {"ok": True})
            return

        m_st = re.fullmatch(r"/api/students/([^/]+)", path)
        if m_st:
            from urllib.parse import unquote
            usn = unquote(m_st.group(1)).strip().upper()
            d = self._read_json()
            with _db_lock, get_conn() as conn:
                user = conn.execute(
                    "SELECT * FROM users WHERE upper(student_id) = ? OR upper(username) = ? LIMIT 1",
                    (usn, usn),
                ).fetchone()
                if not user:
                    self._send_json(404, {"message": "Student not found"})
                    return
                if "name" in d or "email" in d or "branch" in d or "semester" in d or "section" in d:
                    conn.execute(
                        """
                        UPDATE users SET
                            full_name = COALESCE(NULLIF(?, ''), full_name),
                            email = COALESCE(NULLIF(?, ''), email),
                            department = COALESCE(NULLIF(?, ''), department),
                            semester = COALESCE(NULLIF(?, ''), semester),
                            section = COALESCE(NULLIF(?, ''), section)
                        WHERE id = ?
                        """,
                        (
                            d.get("name", ""),
                            (d.get("email") or "").lower(),
                            d.get("branch", ""),
                            str(d.get("semester", "")),
                            d.get("section", ""),
                            user["id"],
                        ),
                    )
                if d.get("password") and len(str(d["password"]).strip()) >= 8:
                    conn.execute(
                        "UPDATE users SET password_hash = ? WHERE id = ?",
                        (hash_password(str(d["password"]).strip()), user["id"]),
                    )
                sp = conn.execute("SELECT * FROM student_profiles WHERE user_id = ?", (user["id"],)).fetchone()
                if not sp:
                    conn.execute("INSERT INTO student_profiles (user_id, usn) VALUES (?, ?)", (user["id"], usn))
                updates = []
                params = []
                field_map = {
                    "rollNo": "roll_no",
                    "batch": "batch",
                    "cgpa": "cgpa",
                    "mentor": "mentor",
                    "gmail": "gmail",
                    "phone": "phone",
                    "dob": "dob",
                    "bloodGroup": "blood_group",
                    "guardianName": "guardian_name",
                    "guardianPhone": "guardian_phone",
                    "address": "address",
                    "mentor_notes": "mentor_notes",
                }
                for key, col in field_map.items():
                    if key in d:
                        updates.append(f"{col} = ?")
                        params.append(d[key])
                if "documents" in d:
                    updates.append("documents_json = ?")
                    params.append(json.dumps(d["documents"]))
                if updates:
                    params.append(user["id"])
                    conn.execute(f"UPDATE student_profiles SET {', '.join(updates)} WHERE user_id = ?", params)
                conn.commit()
            self._send_json(200, {"ok": True})
            return

        self._send_json(404, {"message": "Endpoint not found"})

    def do_DELETE(self):
        path = urlparse(self.path).path

        m_dept = re.fullmatch(r"/api/admin/departments/(\d+)", path)
        if m_dept:
            admin = self._auth_user()
            if not admin or admin["role"] != "admin":
                self._send_json(401, {"message": "Admin authentication required"})
                return
            did = int(m_dept.group(1))
            with _db_lock, get_conn() as conn:
                row = conn.execute("SELECT name FROM departments WHERE id = ?", (did,)).fetchone()
                conn.execute("DELETE FROM departments WHERE id = ?", (did,))
                if row:
                    log_audit(conn, admin["id"], f"Deleted department: {row['name']}")
                conn.commit()
            self._send_json(200, {"ok": True})
            return

        m_tt = re.fullmatch(r"/api/timetable/(\d+)", path)
        if m_tt:
            tid = int(m_tt.group(1))
            with _db_lock, get_conn() as conn:
                conn.execute("DELETE FROM timetable WHERE id = ?", (tid,))
                conn.commit()
            self._send_json(200, {"ok": True})
            return

        m_ann = re.fullmatch(r"/api/announcements/(\d+)", path)
        if m_ann:
            aid = int(m_ann.group(1))
            with _db_lock, get_conn() as conn:
                conn.execute("DELETE FROM announcements WHERE id = ?", (aid,))
                conn.commit()
            self._send_json(200, {"ok": True})
            return

        m_evt = re.fullmatch(r"/api/events/(\d+)", path)
        if m_evt:
            eid = int(m_evt.group(1))
            with _db_lock, get_conn() as conn:
                conn.execute("DELETE FROM events WHERE id = ?", (eid,))
                conn.commit()
            self._send_json(200, {"ok": True})
            return

        m_asg = re.fullmatch(r"/api/assignments/(\d+)", path)
        if m_asg:
            aid = int(m_asg.group(1))
            with _db_lock, get_conn() as conn:
                conn.execute("DELETE FROM assignments WHERE id = ?", (aid,))
                conn.commit()
            self._send_json(200, {"ok": True})
            return

        m_mat = re.fullmatch(r"/api/materials/(\d+)", path)
        if m_mat:
            mid = int(m_mat.group(1))
            with _db_lock, get_conn() as conn:
                conn.execute("DELETE FROM materials WHERE id = ?", (mid,))
                conn.commit()
            self._send_json(200, {"ok": True})
            return

        self._send_json(404, {"message": "Endpoint not found"})


if __name__ == "__main__":
    init_db()
    server = ThreadingHTTPServer((HOST, PORT), Campus360Handler)
    print(f"CAMPUS360 Server running on http://{HOST}:{PORT} (DB: {DB_PATH.name})")
    server.serve_forever()

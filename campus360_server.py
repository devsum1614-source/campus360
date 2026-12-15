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
from datetime import datetime
from email.parser import BytesParser
from email.policy import default as email_default
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT_DIR = Path(__file__).resolve().parent
DB_PATH = ROOT_DIR / "campus360.db"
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


def get_conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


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


class Campus360Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass  # Keep terminal output clean

    def _send_cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")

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
                    for r in conn.execute("SELECT * FROM departments ORDER BY id DESC").fetchall()
                ]
                logs = [
                    {"id": r["id"], "action": r["action"], "time": r["created_at"]}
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

        if path == "/api/materials":
            with _db_lock, get_conn() as conn:
                rows = conn.execute("SELECT * FROM materials ORDER BY id DESC").fetchall()
                self._send_json(200, {"materials": [row_to_material_dict(r) for r in rows]})
            return

        if path == "/api/students":
            with _db_lock, get_conn() as conn:
                rows = conn.execute("SELECT * FROM users WHERE role = 'student' AND is_active = 1 ORDER BY id DESC").fetchall()
                self._send_json(
                    200,
                    [
                        {
                            "id": r["id"],
                            "usn": r["student_id"] or r["username"],
                            "name": r["full_name"],
                            "email": r["email"],
                            "branch": r["department"] or "CSE-ISE",
                            "semester": r["semester"] or "3",
                            "section": r["section"] or "A",
                        }
                        for r in rows
                    ],
                )
            return

        if path == "/api/submissions":
            self._send_json(200, [])
            return

        if path == "/api/student/dashboard":
            user = self._auth_user()
            if not user:
                self._send_json(401, {"message": "Authentication required"})
                return
            with _db_lock, get_conn() as conn:
                mats = [row_to_material_dict(r) for r in conn.execute("SELECT * FROM materials ORDER BY id DESC").fetchall()]
                self._send_json(
                    200,
                    {
                        "email": user["email"],
                        "profile": {
                            "fullName": user["full_name"],
                            "usn": user["student_id"],
                            "program": user["department"],
                            "semester": user["semester"],
                            "section": user["section"],
                        },
                        "dashboardState": {"notes": mats},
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

        # Serve static files (HTML, JS, and uploaded files)
        rel = path.lstrip("/") or "campus360-login.html"
        target = (ROOT_DIR / rel).resolve()
        if not str(target).startswith(str(ROOT_DIR)) or not target.is_file():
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
                    conn.execute(
                        "INSERT INTO audit_logs (actor_id, action, created_at) VALUES (?, ?, ?)",
                        (admin["id"], f"Created {role} account: {username} ({email})", now_str()),
                    )
                    row = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
                    conn.commit()
                self._send_json(201, {"user": row_to_user_dict(row)})
            except sqlite3.IntegrityError as exc:
                self._send_json(409, {"message": f"Username or email already exists ({exc})."})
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
                conn.execute(
                    "INSERT INTO audit_logs (actor_id, action, created_at) VALUES (?, ?, ?)",
                    (admin["id"], f"{'Activated' if new_val else 'Deactivated'} account: {row['username']}", now_str()),
                )
                conn.commit()
            self._send_json(200, {"isActive": bool(new_val)})
            return

        if path == "/api/materials":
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

    def do_DELETE(self):
        path = urlparse(self.path).path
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

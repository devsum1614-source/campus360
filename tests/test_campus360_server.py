import json
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import campus360_server


class Campus360CrossPortalTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        tmp = Path(self.temp_dir.name)
        self.db_patch = patch.object(campus360_server, "DB_PATH", tmp / "campus360_test.db")
        self.uploads_patch = patch.object(campus360_server, "UPLOADS_DIR", tmp / "uploads")
        self.db_patch.start()
        self.uploads_patch.start()
        campus360_server.UPLOADS_DIR.mkdir(exist_ok=True)
        campus360_server.init_db()
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), campus360_server.Campus360Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base_url = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.uploads_patch.stop()
        self.db_patch.stop()
        self.temp_dir.cleanup()

    def request_json(self, method, path, payload=None, token="", expected_status=200):
        headers = {}
        data = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(payload).encode("utf-8")
        if token:
            headers["Authorization"] = f"Bearer {token}"
        req = Request(f"{self.base_url}{path}", data=data, headers=headers, method=method)
        try:
            with urlopen(req) as resp:
                self.assertEqual(resp.status, expected_status)
                return json.loads(resp.read().decode("utf-8"))
        except HTTPError as err:
            self.assertEqual(err.code, expected_status)
            body = json.loads(err.read().decode("utf-8"))
            err.close()
            return body

    def login_admin(self):
        res = self.request_json(
            "POST",
            "/api/login",
            {"email": "admin@campus360.edu", "password": "Admin@123", "role": "admin"},
        )
        return res["token"]

    def create_lecturer_and_student(self, admin_token):
        self.request_json(
            "POST",
            "/api/admin/users",
            {
                "fullName": "Prof. Rao",
                "username": "prof_rao",
                "email": "rao@campus360.edu",
                "password": "Password@123",
                "role": "lecturer",
                "department": "CSE",
                "staffId": "FAC101",
            },
            token=admin_token,
            expected_status=201,
        )
        self.request_json(
            "POST",
            "/api/admin/users",
            {
                "fullName": "Asha Student",
                "username": "asha_s",
                "email": "asha@campus360.edu",
                "password": "Password@123",
                "role": "student",
                "department": "CSE",
                "studentId": "4KV23CS010",
                "semester": "5",
                "section": "A",
            },
            token=admin_token,
            expected_status=201,
        )
        lec_token = self.request_json(
            "POST",
            "/api/login",
            {"email": "rao@campus360.edu", "password": "Password@123", "role": "lecturer"},
        )["token"]
        stu_token = self.request_json(
            "POST",
            "/api/login",
            {"email": "4KV23CS010", "password": "Password@123", "role": "student"},
        )["token"]
        return lec_token, stu_token

    def test_admin_accounts_departments_and_role_locked_login(self):
        admin_token = self.login_admin()
        lec_token, stu_token = self.create_lecturer_and_student(admin_token)
        self.assertTrue(lec_token)
        self.assertTrue(stu_token)

        # Student cannot log into lecturer portal
        wrong_role = self.request_json(
            "POST",
            "/api/login",
            {"email": "asha@campus360.edu", "password": "Password@123", "role": "lecturer"},
            expected_status=403,
        )
        self.assertIn("student", wrong_role["message"])

        # Departments persist in SQLite
        dept = self.request_json(
            "POST",
            "/api/admin/departments",
            {"name": "CSE", "hod": "Dr. Rao"},
            token=admin_token,
            expected_status=201,
        )["department"]
        dash = self.request_json("GET", "/api/admin/dashboard", token=admin_token)
        self.assertEqual(len(dash["departments"]), 1)
        self.assertEqual(dash["departments"][0]["hod"], "Dr. Rao")
        self.request_json("DELETE", f"/api/admin/departments/{dept['id']}", token=admin_token)

    def test_timetable_announcements_and_events_sync_across_all_portals(self):
        admin_token = self.login_admin()
        lec_token, stu_token = self.create_lecturer_and_student(admin_token)

        # Admin posts a Monday timetable slot; Lecturer posts a Tuesday slot
        tt1 = self.request_json(
            "POST",
            "/api/timetable",
            {
                "day": "Mon",
                "time": "09:00 AM - 10:00 AM",
                "subject": "CS501 - DBMS",
                "faculty": "Prof. Rao",
                "room": "LH-301",
                "branch": "CSE",
                "createdByRole": "admin",
            },
            token=admin_token,
            expected_status=201,
        )["slot"]
        self.request_json(
            "POST",
            "/api/timetable",
            {
                "day": "Tue",
                "time": "10:00 AM - 11:00 AM",
                "subject": "CS502 - OS",
                "faculty": "Prof. Rao",
                "room": "LH-302",
                "branch": "CSE",
                "createdByRole": "lecturer",
            },
            token=lec_token,
            expected_status=201,
        )

        # Admin posts announcement; Lecturer posts announcement
        self.request_json(
            "POST",
            "/api/announcements",
            {
                "title": "College Tech Fest Notice",
                "message": "Mandatory orientation at 10 AM.",
                "category": "event",
                "target_section": "All",
                "createdByRole": "admin",
            },
            token=admin_token,
            expected_status=201,
        )
        ann_lec = self.request_json(
            "POST",
            "/api/announcements",
            {
                "title": "IA-2 Syllabus",
                "message": "Modules 1 to 3 included.",
                "category": "exam",
                "target_section": "CSE - A",
                "createdByRole": "lecturer",
            },
            token=lec_token,
            expected_status=201,
        )["announcement"]

        # Lecturer creates an event
        evt = self.request_json(
            "POST",
            "/api/events",
            {
                "title": "Cloud AI Workshop",
                "event_date": "2026-12-22",
                "venue": "Auditorium",
                "category": "Workshop",
                "createdByRole": "lecturer",
            },
            token=lec_token,
            expected_status=201,
        )["event"]

        # Student sees timetable, announcements, and event via /api/student/dashboard
        stu_dash = self.request_json("GET", "/api/student/dashboard", token=stu_token)
        ds = stu_dash["dashboardState"]
        self.assertEqual(len(ds["timetable"]["Mon"]), 1)
        self.assertEqual(ds["timetable"]["Mon"][0]["subject"], "CS501 - DBMS")
        self.assertEqual(len(ds["timetable"]["Tue"]), 1)
        self.assertEqual(len(ds["announcements"]), 2)
        self.assertEqual(len(ds["events"]), 1)
        self.assertFalse(ds["events"][0]["registered"])

        # Student registers for event -> Lecturer & Admin see registration
        reg = self.request_json(
            "POST",
            f"/api/events/{evt['id']}/register",
            {"usn": "4KV23CS010", "studentName": "Asha Student"},
            token=stu_token,
        )
        self.assertTrue(reg["registered"])
        self.assertEqual(reg["registrationCount"], 1)

        regs = self.request_json("GET", f"/api/events/{evt['id']}/registrations", token=lec_token)
        self.assertEqual(len(regs), 1)
        self.assertEqual(regs[0]["usn"], "4KV23CS010")

        # Delete timetable slot and announcement -> removed from Student dashboard
        self.request_json("DELETE", f"/api/timetable/{tt1['id']}", token=admin_token)
        self.request_json("DELETE", f"/api/announcements/{ann_lec['id']}", token=lec_token)
        stu_dash_after = self.request_json("GET", "/api/student/dashboard", token=stu_token)
        self.assertEqual(len(stu_dash_after["dashboardState"]["timetable"]["Mon"]), 0)
        self.assertEqual(len(stu_dash_after["dashboardState"]["announcements"]), 1)

    def test_materials_assignments_attendance_and_queries_flow(self):
        admin_token = self.login_admin()
        lec_token, stu_token = self.create_lecturer_and_student(admin_token)

        # Lecturer publishes VTU material
        mat = self.request_json(
            "POST",
            "/api/materials",
            {
                "branch": "CSE-ISE",
                "scheme": "2022 Scheme",
                "sem": "5",
                "subject": "BCS501",
                "subjectName": "Software Engineering",
                "module": "Module 1",
                "title": "SDLC Notes",
            },
            token=lec_token,
            expected_status=201,
        )
        self.assertTrue(mat["id"])

        # Lecturer marks attendance
        att = self.request_json(
            "POST",
            "/api/attendance",
            {"usn": "4KV23CS010", "subject": "BCS501", "date": "2026-12-17", "status": "Present"},
            token=lec_token,
        )
        self.assertTrue(att["ok"])
        att_rows = self.request_json("GET", "/api/attendance", token=lec_token)
        self.assertEqual(len(att_rows), 1)

        # Lecturer creates assignment & marks submission
        asg = self.request_json(
            "POST",
            "/api/assignments",
            {"subject": "BCS501", "title": "ER Diagram", "due_date": "2026-12-25"},
            token=lec_token,
            expected_status=201,
        )["assignment"]
        self.request_json(
            "POST",
            "/api/submissions",
            {"assignment_id": asg["id"], "usn": "4KV23CS010", "status": "Submitted", "grade": "A+"},
            token=lec_token,
        )

        # Student asks query -> Lecturer replies -> Student sees reply
        q = self.request_json(
            "POST",
            "/api/queries",
            {"usn": "4KV23CS010", "subject": "BCS501", "question": "Is Module 2 in IA-1?"},
            token=stu_token,
            expected_status=201,
        )
        self.request_json(
            "POST",
            f"/api/queries/{q['id']}/reply",
            {"reply": "Yes, Module 1 and 2."},
            token=lec_token,
        )

        stu_dash = self.request_json("GET", "/api/student/dashboard", token=stu_token)
        ds = stu_dash["dashboardState"]
        self.assertEqual(len(ds["notes"]), 1)
        self.assertEqual(len(ds["assignmentsRaw"]), 1)
        self.assertEqual(ds["submissionsRaw"][0]["status"], "Submitted")
        self.assertEqual(ds["queries"][0]["reply"], "Yes, Module 1 and 2.")

        # Student persists personal dashboard vault & reloads it
        self.request_json(
            "PUT",
            "/api/student/dashboard",
            {"dashboardState": {"documents": [{"id": "d1", "name": "10th.pdf"}]}},
            token=stu_token,
        )
        stu_dash2 = self.request_json("GET", "/api/student/dashboard", token=stu_token)
        self.assertEqual(stu_dash2["dashboardState"]["documents"][0]["name"], "10th.pdf")


if __name__ == "__main__":
    unittest.main()

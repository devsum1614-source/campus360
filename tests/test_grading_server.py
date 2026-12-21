import base64
import json
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from unittest.mock import patch

import grading_server


class GradingServerTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path_patch = patch.object(
            grading_server,
            "DB_PATH",
            Path(self.temp_dir.name) / "results.sqlite3",
        )
        self.db_path_patch.start()
        grading_server.init_db()
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), grading_server.GradingHandler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base_url = f"http://127.0.0.1:{self.server.server_port}"
        self.g4f_patch = patch.object(
            grading_server,
            "request_g4f",
            return_value={"response": json.dumps({"score": 8, "feedback": "Clear explanation."}), "model": "g4f:AgentTools/auto"},
        )
        self.g4f_patch.start()

    def tearDown(self):
        self.g4f_patch.stop()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.db_path_patch.stop()
        self.temp_dir.cleanup()

    def post_json(self, path, payload, expected_status=200):
        request = Request(
            f"{self.base_url}{path}",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urlopen(request) as response:
                self.assertEqual(response.status, expected_status)
                return json.loads(response.read().decode("utf-8"))
        except HTTPError as error:
            self.assertEqual(error.code, expected_status)
            return json.loads(error.read().decode("utf-8"))

    def test_suggests_score_and_computes_standing_from_existing_rule(self):
        result = self.post_json("/api/grade/suggest", {
            "role": "lecturer",
            "usn": "1RV23CS001",
            "subject": "CS501",
            "subjectName": "Databases",
            "assessment": "Quiz 1",
            "maxScore": 10,
            "rubric": "Award credit for correct SQL reasoning.",
            "response": "A SELECT query reads rows from a table.",
        })
        self.assertEqual(result["suggestion"]["score"], 8)
        self.assertEqual(result["suggestion"]["standing"], "Distinction")

    def test_result_requires_explicit_approval_and_persists_to_sqlite(self):
        base_payload = {
            "role": "admin",
            "usn": "1rv23cs001",
            "subject": "cs501",
            "subjectName": "Databases",
            "assessment": "Quiz 1",
            "maxScore": 10,
            "score": 6,
            "standing": "Fail",
            "feedback": "Reviewed by admin.",
            "approved": False,
            "aiAssisted": True,
        }
        rejected = self.post_json("/api/marks", base_payload, expected_status=400)
        self.assertIn("confirm approval", rejected["error"])

        base_payload["approved"] = True
        result = self.post_json("/api/marks", base_payload)
        self.assertEqual(result["mark"]["standing"], "Good")
        self.assertEqual(result["mark"]["approvedBy"], "admin")

        with urlopen(f"{self.base_url}/api/marks") as response:
            marks = json.loads(response.read().decode("utf-8"))["marks"]
        self.assertEqual(len(marks), 1)
        self.assertEqual(marks[0]["usn"], "1RV23CS001")
        self.assertNotIn("file_data", marks[0])

    def test_remote_browser_origin_is_rejected(self):
        request = Request(
            f"{self.base_url}/api/marks",
            data=json.dumps({"approved": True}).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Origin": "https://attacker.example",
            },
            method="POST",
        )
        with self.assertRaises(HTTPError) as error:
            urlopen(request)
        self.assertEqual(error.exception.code, 403)
        error.exception.close()

    def test_published_result_file_is_stored_and_downloadable(self):
        result = self.post_json("/api/marks", {
            "role": "lecturer",
            "usn": "1RV23CS002",
            "subject": "CS502",
            "assessment": "IA-1",
            "maxScore": 20,
            "score": 15,
            "standing": "Auto",
            "approved": True,
            "fileName": "result.txt",
            "fileData": base64.b64encode(b"approved result").decode("ascii"),
        })
        with urlopen(f"{self.base_url}/api/marks/{result['mark']['id']}/file") as response:
            self.assertEqual(response.read(), b"approved result")
            self.assertIn("result.txt", response.headers["Content-Disposition"])

    def test_manual_standing_override_remains_available(self):
        result = self.post_json("/api/marks", {
            "role": "lecturer",
            "usn": "1RV23CS003",
            "subject": "CS503",
            "assessment": "Semester Result",
            "maxScore": 10,
            "score": 9,
            "standing": "Withheld",
            "approved": True,
            "aiAssisted": False,
        })
        self.assertEqual(result["mark"]["standing"], "Withheld")

    def test_out_of_range_model_score_is_rejected(self):
        with patch.object(
            grading_server,
            "request_g4f",
            return_value={"response": json.dumps({"score": 11, "feedback": "Too high."}), "model": "g4f:AgentTools/auto"},
        ):
            result = self.post_json("/api/grade/suggest", {
                "role": "lecturer",
                "usn": "1RV23CS001",
                "subject": "CS501",
                "assessment": "Quiz 1",
                "maxScore": 10,
                "response": "Answer.",
            }, expected_status=502)
        self.assertIn("between 0 and 10", result["error"])

    def test_bulk_ai_result_file_publishes_to_all_students(self):
        csv_content = (
            "USN,Student Name,Subject,Subject Name,Assessment,Score,MaxScore,Remarks\n"
            "4KV23CS001,sugam,BCS302,Digital Design,IA2,27,30,Excellent logic design\n"
            "4KV23QA001,QA Student,BCS302,Digital Design,IA2,20,30,Good effort\n"
        )
        bulk_ai_response = {
            "response": json.dumps({
                "results": [
                    {
                        "usn": "4KV23CS001",
                        "studentName": "sugam",
                        "subject": "BCS302",
                        "subjectName": "Digital Design",
                        "assessment": "IA2",
                        "score": 27,
                        "maxScore": 30,
                        "feedback": "Excellent logic design",
                    },
                    {
                        "usn": "4KV23QA001",
                        "studentName": "QA Student",
                        "subject": "BCS302",
                        "subjectName": "Digital Design",
                        "assessment": "IA2",
                        "score": 20,
                        "maxScore": 30,
                        "feedback": "Good effort",
                    },
                ]
            }),
            "model": "g4f:AgentTools/auto",
        }
        with patch.object(grading_server, "request_g4f", return_value=bulk_ai_response):
            result = self.post_json("/api/results/bulk-ai", {
                "role": "lecturer",
                "approvedBy": "Prof. Rajesh",
                "fileName": "class_results.csv",
                "fileData": base64.b64encode(csv_content.encode("utf-8")).decode("ascii"),
                "defaultAssessment": "IA2",
                "defaultMaxScore": 30,
                "autoPublish": True,
            })
        self.assertTrue(result["ok"])
        self.assertTrue(result["published"])
        self.assertEqual(result["publishedCount"], 2)
        with urlopen(f"{self.base_url}/api/marks") as response:
            marks = json.loads(response.read().decode("utf-8"))["marks"]
        self.assertEqual(len(marks), 2)
        by_usn = {m["usn"]: m for m in marks}
        self.assertEqual(by_usn["4KV23CS001"]["standing"], "Distinction")
        self.assertEqual(by_usn["4KV23QA001"]["standing"], "Good")


if __name__ == "__main__":
    unittest.main()

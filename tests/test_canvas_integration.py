"""Connect -> import 3 courses -> sync -> 401 auto-disconnect -> disconnect, against a mocked Canvas."""
import base64
import io
import json
import logging
import os
import pathlib
import sys
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qsl, urlparse

from fastapi import BackgroundTasks, HTTPException

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))
os.environ["CANVAS_TOKEN_KEY"] = base64.b64encode(b"z" * 32).decode()

from fake_supabase import FakeDB  # noqa: E402
from routers import canvas, classes  # noqa: E402
from services import canvas_client, canvas_files, log_scrub, models, sync_state  # noqa: E402
from services.entitlements import BudgetReached  # noqa: E402

TOKEN = "1234~" + "Zq9" * 21 + "w"
HOST = "testu.instructure.com"
COURSES = [
    {"id": 101, "name": "Principles of Management", "course_code": "MGT-300-102", "term": {"name": "Fall 2026"}},
    {"id": 102, "name": "Film History", "course_code": "FILM 201.01", "term": {"name": "Fall 2026"}},
    {"id": 103, "name": "Organic Chemistry", "course_code": "CHEM 2410", "term": {"name": "Fall 2026"}},
]


class FakeResponse:
    def __init__(self, status, body=None, headers=None):
        self.status_code, self._body, self.headers = status, body, headers or {"X-Rate-Limit-Remaining": "700"}
        self.ok = 200 <= status < 300
        self.is_redirect = False
        self.text = json.dumps(body) if body is not None else ""
        self.links = {}

    def json(self):
        return self._body


class FakeCanvas:
    """Answers only the read-only endpoints; records every request."""

    def __init__(self):
        self.calls = []
        self.unauthorized = False
        self.files_denied_401 = False
        self.linked = False  # a class that keeps its files in Pages and assignments

    def mount(self, prefix, adapter):  # the client pins its session to the checked address
        self.mounted = (prefix, adapter)

    def request(self, method, url, headers=None, **_kwargs):
        parsed = urlparse(url)
        assert parsed.hostname == HOST
        assert headers["Authorization"] == f"Bearer {TOKEN}"
        self.calls.append((method, parsed.path, parse_qsl(parsed.query)))
        if self.unauthorized:
            return FakeResponse(401, {"errors": [{"message": "Invalid access token."}]})
        path = parsed.path
        if path == "/api/v1/users/self":
            return FakeResponse(200, {"id": 9, "name": "Sam Student"})
        if path == "/api/v1/courses":
            return FakeResponse(200, COURSES)
        for course in COURSES:
            base = f"/api/v1/courses/{course['id']}"
            if path == base:
                return FakeResponse(200, {**course, "syllabus_body": "<p>Leadership, motivation and organizational design. Grading: 40% exams.</p>"})
            if self.linked and path == base + "/modules":
                return FakeResponse(200, [{"name": "Week 1", "items": [{"title": "Readings", "type": "Page", "page_url": "week-1-readings"}]}])
            if self.linked and path == base + "/files":
                return FakeResponse(200, [])
            if self.linked and path == base + "/pages/week-1-readings":
                return FakeResponse(200, {"body": f'<p>Read <a href="https://{HOST}/courses/{course["id"]}/files/501?wrap=1">Chapter 1 slides</a> first.</p>'})
            if self.linked and path == base + "/assignments":
                return FakeResponse(200, [{"id": 1, "name": "Essay", "description": f'<p>Rubric: <img src="/courses/{course["id"]}/files/502/preview"></p>'}])
            if self.linked and path == base + "/files/502":
                return FakeResponse(200, {"id": 502, "display_name": "Essay rubric.pdf", "size": 2048, "content-type": "application/pdf"})
            if path == base + "/modules":
                return FakeResponse(200, [{"name": "Week 1: Planning", "items": [{"title": "Strategy basics"}, {"title": "Week 1 slides", "type": "File", "content_id": 77}]}])
            if path == base + "/files" and self.files_denied_401:
                return FakeResponse(401, {"status": "unauthorized", "errors": [{"message": "user not authorized to perform that action"}]})
            if path == base + "/assignments":
                return FakeResponse(200, [
                    {"id": course["id"] * 10, "name": "Case study", "due_at": "2026-11-01T05:00:00Z", "points_possible": 10,
                     "submission": {"score": 9}},
                ])
        return FakeResponse(404, {"errors": []})


class CanvasIntegrationTests(unittest.TestCase):
    def setUp(self):
        canvas_files.forget("user-1")
        self.db = FakeDB()
        self.db.rows("canvas_school_policy").append({"domain": "canvas.missouri.edu", "school_name": "University of Missouri", "tokens_allowed": False})
        self.canvas = FakeCanvas()
        self.log_stream = io.StringIO()
        self.handler = logging.StreamHandler(self.log_stream)
        self.handler.addFilter(log_scrub.ScrubFilter())
        logging.getLogger().addHandler(self.handler)
        logging.getLogger().setLevel(logging.DEBUG)
        self.patches = [
            patch.object(canvas, "get_user_id", return_value="user-1"),
            patch.object(classes, "get_user_id", return_value="user-1"),
            patch.object(canvas, "get_supabase", return_value=self.db),
            patch.object(classes, "get_supabase", return_value=self.db),
            patch.object(sync_state, "get_supabase", return_value=self.db),
            patch.object(canvas_client.requests, "Session", return_value=self.canvas),
            patch.object(canvas_client, "_public_addresses", return_value=["203.0.113.10"]),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        logging.getLogger().removeHandler(self.handler)

    @staticmethod
    def run_tasks(tasks):
        for task in tasks.tasks:
            task.func(*task.args, **task.kwargs)

    def test_sync_writes_every_course_in_one_upsert(self):
        self.connect()
        writes = []
        table = self.db.table

        def counting(name):
            query = table(name)
            if name == "canvas_courses":
                original = query.upsert
                query.upsert = lambda payload, **kw: (writes.append(payload), original(payload, **kw))[1]
            return query

        with patch.object(self.db, "table", side_effect=counting):
            canvas.sync(self.db, "user-1")
        self.assertEqual(len(writes), 1)
        self.assertEqual(sorted(r["canvas_course_id"] for r in writes[0]), [101, 102, 103])

    def connect(self):
        return canvas.connect(canvas.ConnectRequest(canvas_url=f"https://{HOST}", token=TOKEN, expires_at="2026-12-15", acknowledged=True), "Bearer x")

    def test_full_lifecycle(self):
        status = self.connect()
        self.assertTrue(status["connected"])
        self.assertEqual(len(status["courses"]), 3)
        self.assertEqual(status["last4"], TOKEN[-4:])
        self.assertNotIn(TOKEN, json.dumps(status))
        stored = self.db.rows("canvas_tokens")[0]
        self.assertNotIn(TOKEN, json.dumps(stored))
        self.assertEqual(set(stored), {"user_id", "ciphertext", "iv", "last4", "expires_at", "created_at"})

        # Import all three courses.
        for course in COURSES:
            status = canvas.set_import(course["id"], canvas.ImportRequest(imported=True), "Bearer x")
        self.assertTrue(all(c["imported"] for c in status["courses"]))
        codes = sorted(r["course_code_normalized"] for r in self.db.rows("classes"))
        self.assertEqual(codes, ["CHEM 2410", "FILM 201", "MGT 300"])
        self.assertEqual(len(self.db.rows("class_memberships")), 3)
        self.assertEqual({m["source"] for m in self.db.rows("class_memberships")}, {"canvas"})
        self.assertEqual(len(self.db.rows("folders")), 3)
        # What's kept: the assignment as Canvas describes it (instructions, rubric, points) and the
        # student's own status and score, for planning, the rubric-aware Tutor and grade alerts.
        # Never the raw syllabus or what the student submitted.
        self.assertEqual(set(self.db.rows("canvas_assignments")[0]), {
            "user_id", "canvas_assignment_id", "canvas_course_id", "title", "due_at", "submitted", "created_at",
            "points_possible", "submission_types", "description", "rubric", "html_url", "missing", "score", "is_exam", "canvas_updated_at"})
        for row in self.db.rows("canvas_courses"):
            self.assertLessEqual(len(row["topic_summary"]), 600)
            self.assertNotIn("<p>", row["topic_summary"])
        self.assertNotIn("submission_comments", json.dumps(self.db.tables))
        listed = classes.list_classes("Bearer x")["classes"]
        self.assertEqual([c["code"] for c in listed], ["CHEM 2410", "FILM 201", "MGT 300"])

        # Sync: blocked inside 60s; after that it starts in the background and answers at once.
        calls = len(self.canvas.calls)
        tasks = BackgroundTasks()
        status = canvas.sync_now(tasks, "Bearer x")
        self.assertEqual((len(tasks.tasks), status["syncing"]), (0, False))
        self.assertEqual(len(self.canvas.calls), calls)
        self.db.rows("canvas_connections")[0]["last_synced_at"] = (datetime.now(timezone.utc) - timedelta(hours=7)).isoformat()
        tasks = BackgroundTasks()
        status = canvas.sync_now(tasks, "Bearer x")
        self.assertTrue(status["syncing"])
        self.assertTrue(status["connected"])
        self.assertEqual(len(self.canvas.calls), calls)  # nothing ran inside the request
        # A second click while it runs doesn't start another sync.
        again = BackgroundTasks()
        self.assertTrue(canvas.sync_now(again, "Bearer x")["syncing"])
        self.assertEqual(len(again.tasks), 0)
        self.run_tasks(tasks)
        self.assertGreater(len(self.canvas.calls), calls)
        self.assertFalse(canvas.canvas_status(BackgroundTasks(), "Bearer x")["syncing"])
        self.assertTrue(all(method == "GET" for method, _, _ in self.canvas.calls))
        # Every call is logged by endpoint name and status only.
        self.assertIn("courses.list", {a["endpoint"] for a in self.db.rows("canvas_activity")})

        # Background sync is scheduled only when 6 hours have passed.
        tasks = BackgroundTasks()
        canvas.canvas_status(tasks, "Bearer x")
        self.assertEqual(len(tasks.tasks), 0)

        # 401: the background sync auto-disconnects; the next status asks to reconnect.
        self.canvas.unauthorized = True
        self.db.rows("canvas_connections")[0]["last_synced_at"] = (datetime.now(timezone.utc) - timedelta(hours=7)).isoformat()
        tasks = BackgroundTasks()
        canvas.sync_now(tasks, "Bearer x")
        self.run_tasks(tasks)
        self.assertEqual(self.db.rows("canvas_tokens"), [])
        self.assertEqual(self.db.rows("canvas_courses"), [])
        self.assertEqual(self.db.rows("canvas_assignments"), [])
        self.assertEqual(self.db.rows("canvas_connections")[0]["status"], "needs_reconnect")
        self.assertEqual(canvas.canvas_status(BackgroundTasks(), "Bearer x")["status"], "needs_reconnect")
        with self.assertRaises(HTTPException) as caught:
            canvas.sync_now(BackgroundTasks(), "Bearer x")
        self.assertEqual(caught.exception.detail, "Reconnect Canvas")

        # Reconnect, then disconnect deletes everything.
        self.canvas.unauthorized = False
        self.connect()
        result = canvas.disconnect("Bearer x")
        self.assertEqual(result["settings_url"], f"https://{HOST}/profile/settings")
        for table in ("canvas_tokens", "canvas_courses", "canvas_assignments", "canvas_connections"):
            self.assertEqual(self.db.rows(table), [], table)

        self.assertNotIn(TOKEN, self.log_stream.getvalue())

    # Everything stored from Canvas, by table.
    CANVAS_DATA = ("canvas_tokens", "canvas_courses", "canvas_assignments", "canvas_announcements", "canvas_activity",
                   "connector_settings", "deadline_changes")

    def store_canvas_data(self, user_id):
        """What syncs leave behind for one student, next to rows that aren't Canvas's."""
        for table, row in (
            ("canvas_tokens", {"last4": "abcd"}),
            ("canvas_connections", {"canvas_domain": HOST, "status": "connected"}),
            ("canvas_courses", {"canvas_course_id": 101, "name": "Management", "current_score": 81.0}),
            ("canvas_assignments", {"canvas_assignment_id": 1010, "canvas_course_id": 101, "title": "Case study"}),
            ("canvas_announcements", {"canvas_announcement_id": 7, "canvas_course_id": 101, "title": "Midterm moved", "message": "Now Friday."}),
            ("canvas_calendar_connections", {"feed_url": "https://testu.instructure.com/feeds/calendars/user_x.ics"}),
            ("canvas_activity", {"endpoint": "courses.list", "status": 200}),
            ("connector_settings", {"connector": "canvas", "tutor": False, "assistant": False, "last_synced_at": "2026-11-01T00:00:00Z", "last_error": "x",
                                    "needs_reconnect": True, "stats": {"alerts": [{"kind": "grade_drop", "from": 91.0, "to": 81.0}],
                                                                       "auto_import": [101], "exam_dismissed": ["canvas-1010"]}}),
            ("connector_settings", {"connector": "gmail", "stats": {"watch_dates": True}}),
            *(("deadline_changes", {"id": f"{user_id}-{source}-{status}", "source": source, "status": status, "item_key": "canvas-1010", "kind": "moved",
                                    "title": "Case study", "summary": "Moved to Friday.", "sender": "Management", "new_due": "2026-11-06T05:00:00Z"})
              for source in ("canvas_announcement", "gmail") for status in ("pending", "dismissed", "accepted")),
        ):
            self.db.table(table).insert({"user_id": user_id, **row}).execute()

    def rows_of(self, user_id):
        return {table: [row for row in self.db.rows(table) if row["user_id"] == user_id] for table in (*self.CANVAS_DATA, "canvas_connections")}

    def canvas_rows(self, user_id):
        """What is left of Canvas for a student: a settings row counts only while a sync's data is in it."""
        rows = self.rows_of(user_id)
        rows["connector_settings"] = [row for row in rows["connector_settings"]
                                      if row.get("stats") or row.get("last_synced_at") or row.get("last_error") or row.get("needs_reconnect")]
        return {table: found for table, found in rows.items() if found}

    def test_disconnect_deletes_everything_from_canvas_and_only_this_students(self):
        for user_id in ("user-1", "user-2"):
            self.store_canvas_data(user_id)
        before = json.dumps(self.rows_of("user-2"))
        canvas.disconnect("Bearer x")
        left = self.rows_of("user-1")
        for table in ("canvas_tokens", "canvas_connections", "canvas_courses", "canvas_assignments", "canvas_announcements", "canvas_activity"):
            self.assertEqual(left[table], [], table)
        self.assertEqual({row["connector"]: row["stats"] for row in left["connector_settings"]},
                         {"canvas": {"exam_dismissed": ["canvas-1010"]}, "gmail": {"watch_dates": True}})
        changes = {row["id"]: row for row in left["deadline_changes"]}
        # Changes found in mail aren't Canvas's. A date the student accepted holds, without the announcement's words.
        self.assertEqual(set(changes), {f"user-1-gmail-{status}" for status in ("pending", "dismissed", "accepted")} | {"user-1-canvas_announcement-accepted"})
        accepted = changes["user-1-canvas_announcement-accepted"]
        self.assertEqual([accepted[key] for key in ("title", "summary", "sender", "new_due")], ["", "", "", "2026-11-06T05:00:00Z"])
        self.assertEqual(changes["user-1-gmail-accepted"]["summary"], "Moved to Friday.")
        self.assertEqual(json.dumps(self.rows_of("user-2")), before)
        # A calendar link is its own connection, with its own Disconnect.
        self.assertEqual({row["user_id"] for row in self.db.rows("canvas_calendar_connections")}, {"user-1", "user-2"})

    def test_an_expired_token_keeps_what_reconnecting_would_not_bring_back(self):
        """Canvas is only asked for two weeks of announcements, so older ones would be gone for good."""
        self.store_canvas_data("user-1")
        canvas._auto_disconnect(self.db, "user-1")
        left = self.rows_of("user-1")
        for table in ("canvas_tokens", "canvas_courses", "canvas_assignments"):
            self.assertEqual(left[table], [], table)
        self.assertEqual(len(left["canvas_announcements"]), 1)
        self.assertEqual(len(left["connector_settings"]), 2)
        self.assertEqual(len(left["deadline_changes"]), 6)
        # Disconnect, offered next to Reconnect, then deletes it.
        self.assertEqual(canvas._status(self.db, "user-1")["status"], "needs_reconnect")
        canvas.disconnect("Bearer x")
        left = self.rows_of("user-1")
        for table in ("canvas_connections", "canvas_announcements", "canvas_activity"):
            self.assertEqual(left[table], [], table)
        self.assertEqual(left["connector_settings"][0]["stats"], {"exam_dismissed": ["canvas-1010"]})
        self.assertEqual(len(left["deadline_changes"]), 4)

    def test_disconnect_keeps_the_switches_and_dismissed_exams_a_calendar_link_uses(self):
        """Canvas has one settings row, for the token and the calendar link both."""
        self.store_canvas_data("user-1")
        canvas.disconnect("Bearer x")
        self.assertEqual(len(self.db.rows("canvas_calendar_connections")), 1)
        row = self.rows_of("user-1")["connector_settings"][0]
        self.assertEqual({key: value for key, value in row.items() if key != "created_at"}, {
            "user_id": "user-1", "connector": "canvas", "tutor": False, "assistant": False,
            "stats": {"exam_dismissed": ["canvas-1010"]}, "last_synced_at": None, "last_error": None, "needs_reconnect": False})

    def test_a_sync_still_running_at_disconnect_leaves_nothing_behind(self):
        """Opening Settings starts a sync, so Disconnect often lands in the middle of one."""
        self.connect()
        canvas.set_import(101, canvas.ImportRequest(imported=True), "Bearer x")
        for unauthorized in (False, True):
            with self.subTest(unauthorized=unauthorized):
                self.connect()
                answer, pressed = self.canvas.request, []

                def disconnect_midway(method, url, **kwargs):
                    if not pressed:
                        pressed.append(True)
                        canvas.disconnect("Bearer x")
                        self.canvas.unauthorized = unauthorized
                    return answer(method, url, **kwargs)

                with patch.object(self.canvas, "request", side_effect=disconnect_midway):
                    try:
                        canvas.sync(self.db, "user-1")
                    except canvas.CanvasUnauthorized:
                        pass
                self.canvas.unauthorized = False
                self.assertTrue(pressed)
                self.assertEqual(self.canvas_rows("user-1"), {})

    def test_a_sync_that_ends_just_before_the_connection_goes_leaves_nothing_behind(self):
        self.store_canvas_data("user-1")
        self.db.tables["connector_settings"] = self.db.tables["deadline_changes"] = []
        delete_token = canvas._delete_token

        def sync_saves_then_delete(db, user_id):
            db.table("canvas_courses").insert({"user_id": user_id, "canvas_course_id": 102}).execute()
            delete_token(db, user_id)

        with patch.object(canvas, "_delete_token", side_effect=sync_saves_then_delete):
            canvas.disconnect("Bearer x")
        self.assertEqual(self.canvas_rows("user-1"), {})

    def test_a_disconnect_that_fails_can_be_pressed_again(self):
        self.store_canvas_data("user-1")
        with patch.object(canvas, "_delete_canvas_data", side_effect=RuntimeError("database down")), self.assertRaises(RuntimeError):
            canvas.disconnect("Bearer x")
        self.assertTrue(canvas._status(self.db, "user-1")["connected"])

    def test_a_class_being_brought_in_at_disconnect_leaves_nothing_behind(self):
        self.connect()
        answer, pressed = self.canvas.request, []

        def disconnect_midway(method, url, **kwargs):
            if not pressed:
                pressed.append(True)
                canvas.disconnect("Bearer x")
            return answer(method, url, **kwargs)

        with patch.object(self.canvas, "request", side_effect=disconnect_midway):
            self.assertEqual(canvas.set_import(101, canvas.ImportRequest(imported=True), "Bearer x")["status"], "none")
        self.assertEqual(self.canvas_rows("user-1"), {})

    def test_hidden_files_page_lists_module_files_and_keeps_the_connection(self):
        self.connect()
        course = COURSES[0]["id"]
        canvas.set_import(course, canvas.ImportRequest(imported=True), "Bearer x")
        # The Files page is hidden (Canvas answers 404): the files linked from Modules are listed.
        self.assertEqual(canvas.list_files(course, "Bearer x")["files"], [{"id": 77, "name": "Week 1 slides", "size": None, "type": None, "kind": "file", "hidden": False}])
        # A 401 "not authorized to perform that action" is a hidden page, not a bad token.
        self.canvas.files_denied_401 = True
        canvas_files.forget("user-1")
        self.assertEqual(len(canvas.list_files(course, "Bearer x")["files"]), 1)
        self.assertTrue(self.db.rows("canvas_tokens"))

    def test_files_linked_from_pages_and_assignments_are_listed(self):
        self.connect()
        course = COURSES[0]["id"]
        canvas.set_import(course, canvas.ImportRequest(imported=True), "Bearer x")
        self.canvas.linked = True
        files = canvas.list_files(course, "Bearer x")["files"]
        self.assertEqual({f["id"]: f["name"] for f in files}, {501: "Chapter 1 slides", 502: "Essay rubric.pdf"})

    def test_grades_follow_canvas_number_and_class_scale(self):
        course = COURSES[0]["id"]
        self.connect()
        canvas.set_import(course, canvas.ImportRequest(imported=True), "Bearer x")
        base = FakeCanvas.request

        def graded(fake, method, url, headers=None, **kwargs):
            path = urlparse(url).path
            if path == f"/api/v1/courses/{course}":
                return FakeResponse(200, {**COURSES[0], "grading_standard_id": 7, "apply_assignment_group_weights": False})
            if path == f"/api/v1/courses/{course}/assignment_groups":
                return FakeResponse(200, [{"name": "All", "assignments": [
                    {"id": 1, "name": "Essay", "points_possible": 100, "submission": {"score": 85}},
                    {"id": 2, "name": "Final", "points_possible": 100, "due_at": "2099-01-01T00:00:00Z", "submission": {}},
                ]}])
            if path == f"/api/v1/courses/{course}/enrollments":
                return FakeResponse(200, [{"type": "StudentEnrollment", "grades": {"current_score": 91.4, "current_grade": None}}])
            if path == f"/api/v1/courses/{course}/grading_standards":
                return FakeResponse(200, [{"id": 7, "grading_scheme": [{"name": "A", "value": 0.94}, {"name": "A-", "value": 0.9}, {"name": "B", "value": 0.8}, {"name": "F", "value": 0}]}])
            return base(fake, method, url, headers=headers, **kwargs)

        with patch.object(FakeCanvas, "request", graded):
            result = canvas.course_grades(course, "Bearer x")
        self.assertEqual((result["canvas_score"], result["letter"], result["scale_source"]), (91.4, "A-", "canvas"))
        self.assertEqual(result["upcoming"][0]["up"]["letter"], "A")

    def test_linked_file_names_are_clean(self):
        from services.canvas_client import _strip_tags, _usable_link_name
        self.assertEqual(_usable_link_name(_strip_tags("Chart of Genesis 1 &amp; 2")), "Chart of Genesis 1 & 2")
        self.assertEqual(_usable_link_name(_strip_tags("<b>Lesson 12</b> &quot;Saul&quot;")), 'Lesson 12 "Saul"')
        for broken in ["Old Testament Timeline (", "click here", "Here", "", 'Lesson "Saul']:
            self.assertEqual(_usable_link_name(_strip_tags(broken)), "", broken)

    def test_linked_pages_are_read_in_parallel(self):
        import threading
        import time as clock
        from services.canvas_client import CanvasClient
        course = COURSES[0]["id"]
        active, peak, lock = [0], [0], threading.Lock()

        class SlowPages(FakeCanvas):
            def request(self, method, url, headers=None, **kwargs):
                path = urlparse(url).path
                if path == f"/api/v1/courses/{course}/modules":
                    items = [{"title": f"P{i}", "type": "Page", "page_url": f"p-{i}"} for i in range(12)]
                    return FakeResponse(200, [{"name": "Week", "items": items}])
                if "/pages/p-" in path:
                    with lock:
                        active[0] += 1
                        peak[0] = max(peak[0], active[0])
                    clock.sleep(0.05)
                    with lock:
                        active[0] -= 1
                    slug = path.rsplit("-", 1)[1]
                    return FakeResponse(200, {"body": f'<a href="/courses/{course}/files/{600 + int(slug)}">File {slug}</a>'})
                if path == f"/api/v1/courses/{course}/assignments":
                    return FakeResponse(200, [])
                return super().request(method, url, headers=headers, **kwargs)

        client = CanvasClient(HOST, TOKEN, http=SlowPages(), resolve=lambda _host: True)
        files = client.linked_files(course)
        self.assertEqual([f["id"] for f in files], [600 + i for i in range(12)], "same files, same order")
        self.assertGreater(peak[0], 1, "linked pages were read one at a time")

    def test_school_that_disallows_tokens_is_refused(self):
        with self.assertRaises(HTTPException) as caught:
            canvas.connect(canvas.ConnectRequest(canvas_url="canvas.missouri.edu", token=TOKEN, acknowledged=True), "Bearer x")
        self.assertEqual(caught.exception.status_code, 403)
        self.assertEqual(caught.exception.detail, "Your school doesn't allow tokens")
        self.assertEqual(self.canvas.calls, [])
        self.assertFalse(canvas.school_policy(school="University of Missouri")["tokens_allowed"])

    def test_acknowledgement_is_required(self):
        with self.assertRaises(HTTPException):
            canvas.connect(canvas.ConnectRequest(canvas_url=HOST, token=TOKEN, acknowledged=False), "Bearer x")
        self.assertEqual(self.db.rows("canvas_tokens"), [])

    def test_token_rejected_on_connect_stores_nothing(self):
        self.canvas.unauthorized = True
        with self.assertRaises(HTTPException):
            self.connect()
        self.assertEqual(self.db.rows("canvas_tokens"), [])

    def test_connect_request_repr_hides_token(self):
        body = canvas.ConnectRequest(canvas_url=HOST, token=TOKEN, acknowledged=True)
        self.assertNotIn(TOKEN, repr(body))
        self.assertNotIn(TOKEN, str(body))


class BackgroundSyncStudentTests(unittest.TestCase):
    def test_a_sync_after_a_request_runs_as_its_student(self):
        """Its AI calls (reading announcements) are written down and capped as the student's, and the next task's never are."""
        seen = []
        with patch.object(canvas, "get_supabase", return_value=None), \
                patch.object(canvas, "sync", side_effect=lambda db, user_id: seen.append(models.current_user_id.get())):
            canvas._sync_in_background("student-1")
            seen.append(models.current_user_id.get())
        self.assertEqual(seen, ["student-1", None])

    def test_a_date_change_that_could_not_be_read_is_still_shown(self):
        """An announcement is read once: when the AI can't (the month is paused), one about a date is flagged, not lost."""
        db = FakeDB()
        posts = [{"id": 1, "context_code": "course_101", "title": "Midterm moved", "message": "<p>The midterm is now Friday at 2 pm.</p>"},
                 {"id": 2, "context_code": "course_101", "title": "Welcome", "message": "<p>Glad to have you all here.</p>"}]
        client = SimpleNamespace(announcements=lambda courses, since: posts)
        with patch.object(canvas, "read_announcement", side_effect=BudgetReached("free")), \
                patch.object(canvas.mail_watch, "propose", return_value=0):
            canvas._sync_announcements(db, "student-1", client, {101: {"name": "Management"}})
        self.assertEqual({row["title"]: row["changes"] for row in db.rows("canvas_announcements")},
                         {"Midterm moved": "deadline", "Welcome": "none"})


if __name__ == "__main__":
    unittest.main()

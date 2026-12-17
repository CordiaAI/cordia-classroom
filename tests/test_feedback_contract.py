import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from pydantic import ValidationError

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), "backend"))
ROOT = Path(__file__).resolve().parents[1]

from fastapi import HTTPException
from routers import feedback


class FluentQuery:
    def __init__(self, data=None):
        self.data = data or []
        self.calls = []

    def _return_self(self, name, *args, **kwargs):
        self.calls.append((name, args, kwargs))
        return self

    def select(self, *args, **kwargs): return self._return_self("select", *args, **kwargs)
    def eq(self, *args, **kwargs): return self._return_self("eq", *args, **kwargs)
    def limit(self, *args, **kwargs): return self._return_self("limit", *args, **kwargs)
    def order(self, *args, **kwargs): return self._return_self("order", *args, **kwargs)
    def range(self, *args, **kwargs): return self._return_self("range", *args, **kwargs)
    def update(self, *args, **kwargs): return self._return_self("update", *args, **kwargs)
    def upsert(self, *args, **kwargs): return self._return_self("upsert", *args, **kwargs)
    def execute(self): return SimpleNamespace(data=self.data)


class MemoryFeedbackQuery:
    def __init__(self, rows):
        self.rows = rows
        self.operation = "select"
        self.payload = None
        self.filters = []
        self.start = 0
        self.end = None

    def upsert(self, payload, **kwargs):
        self.operation = "upsert"
        self.payload = payload
        return self

    def select(self, *_args, **_kwargs):
        self.operation = "select"
        return self

    def update(self, payload):
        self.operation = "update"
        self.payload = payload
        return self

    def eq(self, field, value):
        self.filters.append((field, value))
        return self

    def limit(self, count):
        self.start, self.end = 0, count
        return self

    def order(self, *_args, **_kwargs): return self

    def range(self, start, end):
        self.start, self.end = start, end + 1
        return self

    def _matches(self, row):
        return all(row.get(field) == value for field, value in self.filters)

    def execute(self):
        if self.operation == "upsert":
            duplicate = next((row for row in self.rows if (
                row["user_id"], row["client_request_id"]
            ) == (
                self.payload["user_id"], self.payload["client_request_id"]
            )), None)
            if duplicate:
                return SimpleNamespace(data=[])
            row = {"id": f"feedback-{len(self.rows) + 1}", "created_at": "2026-09-24T12:00:00Z", **self.payload}
            self.rows.append(row)
            return SimpleNamespace(data=[row])
        matches = [row for row in self.rows if self._matches(row)]
        if self.operation == "update":
            for row in matches:
                row.update(self.payload)
        return SimpleNamespace(data=matches[self.start:self.end])


class MemoryFeedbackDatabase:
    def __init__(self):
        self.rows = []

    def table(self, name):
        if name != "feedback":
            raise AssertionError(f"unexpected table: {name}")
        return MemoryFeedbackQuery(self.rows)


class FeedbackContractTests(unittest.TestCase):
    def setUp(self):
        # No test may wake the real feedback task, leave a timer running, or leak wake state.
        class HeldTimer:
            def __init__(self, *args, **kwargs):
                pass

            def start(self):
                pass

        for patcher in (
            patch.dict(os.environ, {"FEEDBACK_RELAY_FIRE_URL": "", "FEEDBACK_RELAY_FIRE_TOKEN": ""}),
            patch.object(feedback, "_last_wake", 0.0),
            patch.object(feedback, "_wake_pending", False),
            patch.object(feedback.threading, "Timer", HeldTimer),
            patch.object(feedback.httpx, "post", side_effect=AssertionError("no real wake in tests")),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_complete_submission_to_review_flow_preserves_account_and_context(self):
        database = MemoryFeedbackDatabase()
        request = feedback.FeedbackRequest(
            message="The displayed explanation contradicts the source.",
            category="incorrect_content",
            page_path="/quiz/guide-9?attempt=private",
            context={"guide_id": "guide-9", "question_id": "question-4"},
            client_request_id="6f0fe5fa-e5e6-4fb1-b4da-36adbc94df2e",
        )
        with (
            patch.dict(os.environ, {"FEEDBACK_REVIEWER_USER_IDS": "staff-user"}, clear=True),
            patch.object(feedback, "get_user_id", side_effect=["student-user", "staff-user"]),
            patch.object(feedback, "get_supabase", return_value=database),
        ):
            submitted = feedback.submit_feedback(request, "Bearer student")
            review_queue = feedback.list_feedback(
                category="incorrect_content",
                status="new",
                limit=50,
                offset=0,
                authorization="Bearer staff",
            )

        self.assertTrue(submitted["submitted"])
        self.assertEqual(len(review_queue["items"]), 1)
        item = review_queue["items"][0]
        self.assertEqual(item["id"], submitted["feedback_id"])
        self.assertEqual(item["user_id"], "student-user")
        self.assertEqual(item["page_path"], "/quiz/guide-9")
        self.assertEqual(item["guide_id"], "guide-9")
        self.assertEqual(item["question_id"], "question-4")

    def test_submission_uses_server_identity_sanitized_context_and_idempotency(self):
        query = FluentQuery([{"id": "feedback-1"}])
        db = MagicMock()
        db.table.return_value = query
        request = feedback.FeedbackRequest(
            message="  The answer is incorrect.  ",
            category="incorrect_content",
            page_path="/quiz/guide-1?token=private#answer",
            context={"guide_id": " guide-1 ", "question_id": "question-2"},
            client_request_id="6f0fe5fa-e5e6-4fb1-b4da-36adbc94df2e",
        )

        with (
            patch.object(feedback, "get_user_id", return_value="user-1"),
            patch.object(feedback, "get_supabase", return_value=db),
        ):
            result = feedback.submit_feedback(request, "Bearer valid")

        self.assertEqual(result, {"submitted": True, "feedback_id": "feedback-1"})
        upsert = next(call for call in query.calls if call[0] == "upsert")
        payload = upsert[1][0]
        self.assertEqual(payload["user_id"], "user-1")
        self.assertEqual(payload["message"], "The answer is incorrect.")
        self.assertEqual(payload["page_path"], "/quiz/guide-1")
        self.assertEqual(payload["guide_id"], "guide-1")
        self.assertEqual(payload["status"], "new")
        self.assertEqual(upsert[2]["on_conflict"], "user_id,client_request_id")
        self.assertTrue(upsert[2]["ignore_duplicates"])

    def test_only_the_senders_own_screenshots_are_kept(self):
        user = "11111111-2222-4333-8444-555555555555"
        other = "99999999-2222-4333-8444-555555555555"
        shot = "6f0fe5fa-e5e6-4fb1-b4da-36adbc94df2e.png"
        query = FluentQuery([{"id": "feedback-1"}])
        db = MagicMock()
        db.table.return_value = query
        request = feedback.FeedbackRequest(
            message="The button overlaps.", category="bug", client_request_id="6f0fe5fa-e5e6-4fb1-b4da-36adbc94df2f",
            attachments=[f"{user}/{shot}", f"{other}/{shot}", "../../etc/passwd"],
        )
        with patch.object(feedback, "get_user_id", return_value=user), patch.object(feedback, "get_supabase", return_value=db):
            feedback.submit_feedback(request, "Bearer valid")
        payload = next(call for call in query.calls if call[0] == "upsert")[1][0]
        self.assertEqual(payload["attachments"], [f"{user}/{shot}"])

    def test_feedback_is_kept_when_the_attachments_column_is_missing(self):
        calls = []

        class OldTable(FluentQuery):
            def upsert(self, row, **kwargs):
                calls.append(row)
                if "attachments" in row:
                    raise RuntimeError("column feedback.attachments does not exist")
                return super().upsert(row, **kwargs)

        user = "11111111-2222-4333-8444-555555555555"
        db = MagicMock()
        db.table.return_value = OldTable([{"id": "feedback-1"}])
        request = feedback.FeedbackRequest(message="Bug", category="bug", client_request_id="6f0fe5fa-e5e6-4fb1-b4da-36adbc94df30",
                                           attachments=[f"{user}/6f0fe5fa-e5e6-4fb1-b4da-36adbc94df2e.jpg"])
        with patch.object(feedback, "get_user_id", return_value=user), patch.object(feedback, "get_supabase", return_value=db):
            result = feedback.submit_feedback(request, "Bearer valid")
        self.assertTrue(result["submitted"])
        self.assertNotIn("attachments", calls[-1])

    def _submit_with_shot(self, relay_ids, signed=None):
        user = "11111111-2222-4333-8444-555555555555"
        shot = f"{user}/6f0fe5fa-e5e6-4fb1-b4da-36adbc94df2e.png"
        query = FluentQuery([{"id": "feedback-1"}])
        db = MagicMock()
        db.table.return_value = query
        db.storage.from_.return_value.create_signed_url.side_effect = signed or (lambda path, seconds: {"signedURL": f"https://x/{path}?s={seconds}"})
        request = feedback.FeedbackRequest(message="Bug", category="bug", client_request_id="6f0fe5fa-e5e6-4fb1-b4da-36adbc94df31", attachments=[shot])
        env = {"FEEDBACK_RELAY_USER_IDS": relay_ids, "FEEDBACK_REVIEWER_USER_IDS": ""}
        with patch.dict(os.environ, env), patch.object(feedback, "get_user_id", return_value=user), patch.object(feedback, "get_supabase", return_value=db):
            result = feedback.submit_feedback(request, "Bearer valid")
        return result, [call for call in query.calls if call[0] == "update"], db

    def test_relay_accounts_get_three_day_screenshot_links(self):
        result, updates, db = self._submit_with_shot("11111111-2222-4333-8444-555555555555")
        self.assertTrue(result["submitted"])
        self.assertEqual(len(updates), 1)
        links = updates[0][1][0]["relay_links"]
        self.assertEqual(len(links), 1)
        self.assertTrue(links[0].endswith(f"s={3 * 24 * 3600}"))
        db.storage.from_.assert_called_with("feedback-attachments")

    def test_other_accounts_get_no_relay_links(self):
        _, updates, db = self._submit_with_shot("99999999-2222-4333-8444-555555555555")
        self.assertEqual(updates, [])
        db.storage.from_.assert_not_called()

    def test_feedback_is_kept_when_relay_links_fail(self):
        def broken(path, seconds):
            raise RuntimeError("storage down")
        result, updates, _ = self._submit_with_shot("11111111-2222-4333-8444-555555555555", broken)
        self.assertTrue(result["submitted"])
        self.assertEqual(updates, [])

    def _submit_with_wake(self, env, rows=None):
        user = "11111111-2222-4333-8444-555555555555"
        db = MagicMock()
        db.table.return_value = FluentQuery([{"id": "feedback-1"}] if rows is None else rows)
        request = feedback.FeedbackRequest(message="Bug", category="bug", client_request_id="6f0fe5fa-e5e6-4fb1-b4da-36adbc94df32")
        base = {"FEEDBACK_RELAY_USER_IDS": user, "FEEDBACK_REVIEWER_USER_IDS": "", "FEEDBACK_RELAY_FIRE_URL": "", "FEEDBACK_RELAY_FIRE_TOKEN": ""}
        started = []

        class NowThread:
            def __init__(self, target, args=()):
                self.target, self.args = target, args

            def start(self):
                started.append(self)
                self.target(*self.args)

        with (
            patch.dict(os.environ, {**base, **env}),
            patch.object(feedback, "get_user_id", return_value=user),
            patch.object(feedback, "get_supabase", return_value=db),
            patch.object(feedback.threading, "Thread", NowThread),
            patch.object(feedback, "_last_wake", 0.0),
            patch.object(feedback.httpx, "post", return_value=SimpleNamespace(status_code=200)) as post,
        ):
            result = feedback.submit_feedback(request, "Bearer valid")
        return result, post, started

    def test_relay_feedback_wakes_claude_with_only_id_and_category(self):
        url = "https://api.anthropic.com/v1/claude_code/routines/trig_x/fire"
        result, post, started = self._submit_with_wake({"FEEDBACK_RELAY_FIRE_URL": url, "FEEDBACK_RELAY_FIRE_TOKEN": "tok"})
        self.assertTrue(result["submitted"])
        self.assertEqual(len(started), 1)
        args, kwargs = post.call_args
        self.assertEqual(args[0], url)
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer tok")
        self.assertIn("feedback-1", kwargs["json"]["text"])
        self.assertNotIn("Bug", kwargs["json"]["text"])  # the message itself never leaves the database

    def test_no_wake_without_secrets_or_with_a_foreign_url(self):
        for env in ({}, {"FEEDBACK_RELAY_FIRE_URL": "https://evil.example/fire", "FEEDBACK_RELAY_FIRE_TOKEN": "tok"}):
            _, post, started = self._submit_with_wake(env)
            post.assert_not_called()
            self.assertEqual(started, [])

    def _burst(self, statuses):
        env = {"FEEDBACK_RELAY_FIRE_URL": "https://api.anthropic.com/x/fire", "FEEDBACK_RELAY_FIRE_TOKEN": "tok"}
        timers, texts = [], []

        class HeldTimer:
            def __init__(self, delay, target):
                self.delay, self.target = delay, target
                timers.append(self)

            def start(self):
                pass

        class NowThread:
            def __init__(self, target, args=()):
                self.target, self.args = target, args

            def start(self):
                self.target(*self.args)

        replies = iter(statuses)

        def post(url, headers, json, timeout):
            texts.append(json["text"])
            return SimpleNamespace(status_code=next(replies))

        with (
            patch.dict(os.environ, env),
            patch.object(feedback, "_last_wake", 0.0),
            patch.object(feedback, "_wake_pending", False),
            patch.object(feedback.threading, "Thread", NowThread),
            patch.object(feedback.threading, "Timer", HeldTimer),
            patch.object(feedback.httpx, "post", side_effect=post),
        ):
            for index in range(3):
                feedback._wake_claude(f"feedback-{index}", "bug")
            for timer in list(timers):
                timer.target()
        return texts, timers

    def test_a_burst_of_feedback_starts_one_run_now_and_one_after_the_minute(self):
        texts, timers = self._burst([200, 200])
        self.assertEqual(len(timers), 1)  # items 2 and 3 share one follow-up
        self.assertTrue(0 < timers[0].delay <= feedback.WAKE_GAP_SECONDS)
        self.assertEqual(len(texts), 2)
        self.assertIn("feedback-0", texts[0])

    def test_a_failed_wake_is_retried_once_with_the_follow_up(self):
        texts, timers = self._burst([503, 200])
        self.assertEqual(len(timers), 1)
        self.assertEqual(len(texts), 2)

    def test_a_single_failed_wake_is_retried_after_the_minute(self):
        env = {"FEEDBACK_RELAY_FIRE_URL": "https://api.anthropic.com/x/fire", "FEEDBACK_RELAY_FIRE_TOKEN": "tok"}
        timers = []

        class HeldTimer:
            def __init__(self, delay, target):
                self.delay, self.target = delay, target
                timers.append(self)

            def start(self):
                pass

        class NowThread:
            def __init__(self, target, args=()):
                self.target, self.args = target, args

            def start(self):
                self.target(*self.args)

        replies = iter([503, 200])
        with (
            patch.dict(os.environ, env),
            patch.object(feedback, "_last_wake", 0.0),
            patch.object(feedback, "_wake_pending", False),
            patch.object(feedback.threading, "Thread", NowThread),
            patch.object(feedback.threading, "Timer", HeldTimer),
            patch.object(feedback.httpx, "post", side_effect=lambda *a, **k: SimpleNamespace(status_code=next(replies))) as post,
        ):
            feedback._wake_claude("feedback-1", "bug")
            self.assertEqual(len(timers), 1)
            self.assertEqual(timers[0].delay, feedback.WAKE_GAP_SECONDS)
            timers[0].target()
            self.assertEqual(post.call_count, 2)
            self.assertFalse(feedback._wake_pending)

    def test_a_wake_that_cannot_start_never_fails_the_submit(self):
        env = {"FEEDBACK_RELAY_FIRE_URL": "https://api.anthropic.com/x/fire", "FEEDBACK_RELAY_FIRE_TOKEN": "tok"}

        class NoThread:
            def __init__(self, *args, **kwargs):
                pass

            def start(self):
                raise RuntimeError("can't start new thread")

        with (
            patch.dict(os.environ, env),
            patch.object(feedback, "_last_wake", 1.0),
            patch.object(feedback, "_wake_pending", False),
            patch.object(feedback.time, "monotonic", return_value=2.0),
            patch.object(feedback.threading, "Timer", NoThread),
        ):
            feedback._wake_claude("feedback-1", "bug")
            self.assertFalse(feedback._wake_pending)

    def test_no_wake_for_a_duplicate_submit(self):
        url = "https://api.anthropic.com/v1/claude_code/routines/trig_x/fire"
        _, post, _ = self._submit_with_wake({"FEEDBACK_RELAY_FIRE_URL": url, "FEEDBACK_RELAY_FIRE_TOKEN": "tok"}, rows=[])
        post.assert_not_called()

    def test_feedback_is_kept_when_the_wake_fails(self):
        url = "https://api.anthropic.com/v1/claude_code/routines/trig_x/fire"
        user = "11111111-2222-4333-8444-555555555555"
        db = MagicMock()
        db.table.return_value = FluentQuery([{"id": "feedback-1"}])
        request = feedback.FeedbackRequest(message="Bug", category="bug", client_request_id="6f0fe5fa-e5e6-4fb1-b4da-36adbc94df33")
        env = {"FEEDBACK_RELAY_USER_IDS": user, "FEEDBACK_REVIEWER_USER_IDS": "", "FEEDBACK_RELAY_FIRE_URL": url, "FEEDBACK_RELAY_FIRE_TOKEN": "tok"}

        class NowThread:
            def __init__(self, target, args=()):
                self.target, self.args = target, args

            def start(self):
                self.target(*self.args)

        with (
            patch.dict(os.environ, env),
            patch.object(feedback, "get_user_id", return_value=user),
            patch.object(feedback, "get_supabase", return_value=db),
            patch.object(feedback.threading, "Thread", NowThread),
            patch.object(feedback, "_last_wake", 0.0),
            patch.object(feedback.httpx, "post", side_effect=RuntimeError("network down")),
        ):
            result = feedback.submit_feedback(request, "Bearer valid")
        self.assertTrue(result["submitted"])

    def test_duplicate_request_returns_existing_item(self):
        insert_query = FluentQuery([])
        duplicate_query = FluentQuery([{"id": "existing-feedback"}])
        db = MagicMock()
        db.table.side_effect = [insert_query, duplicate_query]
        request = feedback.FeedbackRequest(
            message="Still reproducible",
            category="bug",
            client_request_id="6f0fe5fa-e5e6-4fb1-b4da-36adbc94df2e",
        )
        with (
            patch.object(feedback, "get_user_id", return_value="user-1"),
            patch.object(feedback, "get_supabase", return_value=db),
        ):
            result = feedback.submit_feedback(request, "Bearer valid")
        self.assertEqual(result["feedback_id"], "existing-feedback")
        self.assertIn(("eq", ("user_id", "user-1"), {}), duplicate_query.calls)

    def test_input_is_bounded_and_category_is_closed(self):
        for request in (
            {"message": "   ", "category": "bug"},
            {"message": "valid", "category": "feature"},
            {"message": "x" * 2001, "category": "other"},
        ):
            with self.subTest(request=request):
                with self.assertRaises(ValidationError):
                    feedback.FeedbackRequest(
                        **request,
                        client_request_id="6f0fe5fa-e5e6-4fb1-b4da-36adbc94df2e",
                    )

    def test_absolute_or_protocol_relative_paths_are_discarded(self):
        for path in ("https://example.test/private?token=1", "//example.test/private"):
            request = feedback.FeedbackRequest(
                message="valid",
                category="other",
                page_path=path,
                client_request_id="6f0fe5fa-e5e6-4fb1-b4da-36adbc94df2e",
            )
            self.assertIsNone(request.page_path)

    def test_ordinary_user_cannot_read_or_update_review_queue(self):
        with (
            patch.dict(os.environ, {"FEEDBACK_REVIEWER_USER_IDS": "staff-user"}, clear=True),
            patch.object(feedback, "get_user_id", return_value="student-user"),
        ):
            with self.assertRaises(HTTPException) as list_error:
                feedback.list_feedback(authorization="Bearer valid")
            with self.assertRaises(HTTPException) as update_error:
                feedback.update_feedback_status(
                    "feedback-1",
                    feedback.FeedbackStatusUpdate(status="reviewing"),
                    "Bearer valid",
                )
        self.assertEqual(list_error.exception.status_code, 403)
        self.assertEqual(update_error.exception.status_code, 403)

    def test_assigned_reviewer_can_filter_and_change_status(self):
        list_query = FluentQuery([{"id": "feedback-1", "status": "new"}])
        update_query = FluentQuery([{"id": "feedback-1", "status": "planned"}])
        db = MagicMock()
        db.table.side_effect = [list_query, update_query]
        with (
            patch.dict(os.environ, {"FEEDBACK_REVIEWER_USER_IDS": "staff-user"}, clear=True),
            patch.object(feedback, "get_user_id", return_value="staff-user"),
            patch.object(feedback, "get_supabase", return_value=db),
        ):
            listed = feedback.list_feedback(
                category="bug",
                status="new",
                limit=50,
                offset=0,
                authorization="Bearer valid",
            )
            updated = feedback.update_feedback_status(
                "3f2b8c1e-9a4d-4e6f-b1c2-7d8e9f0a1b2c",
                feedback.FeedbackStatusUpdate(status="planned"),
                "Bearer valid",
            )
        self.assertEqual(listed["items"][0]["id"], "feedback-1")
        self.assertIn(("eq", ("category", "bug"), {}), list_query.calls)
        self.assertIn(("eq", ("status", "new"), {}), list_query.calls)
        update_call = next(call for call in update_query.calls if call[0] == "update")
        self.assertEqual(update_call[1][0], {"status": "planned", "reviewed_by": "staff-user"})
        self.assertEqual(updated["item"]["status"], "planned")

    def test_migration_keeps_feedback_behind_the_server(self):
        migration = (ROOT / "supabase" / "migrations" / "20260924183243_beta_feedback_review.sql").read_text(encoding="utf-8")
        self.assertIn("feedback_user_request_once", migration)
        self.assertIn("enable row level security", migration)
        self.assertIn("revoke all on table public.feedback from public, anon, authenticated", migration)
        self.assertIn("grant select, insert, update on table public.feedback to service_role", migration)


if __name__ == "__main__":
    unittest.main()

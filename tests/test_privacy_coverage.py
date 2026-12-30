"""Guard against drift: every table that holds a student's own rows must be removed when the account is deleted
and be in the data download (or be listed there as excluded, with a reason).

The tables come from supabase/migrations and the live schema snapshot, so a migration that adds a table with a
user column fails this test until deletion (a foreign key to auth.users with on delete cascade, or routers/auth.py
_USER_TABLES) and the download (services/account_export.py) cover it.
"""
import glob
import pathlib
import re
import sys
import unittest
from unittest.mock import MagicMock, patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from routers import auth, billing  # noqa: E402
from services import composio  # noqa: E402
from services import account_export  # noqa: E402

# Columns that point at a student.
USER_COLUMNS = ("user_id", "owner_id", "follower_id", "followee_id", "blocker_id", "blocked_id", "user_a", "user_b",
                "requested_by", "reporter_id", "assistant_user_id", "invitee_id", "actor_id", "created_by",
                "added_by", "reviewed_by", "updated_by")

# Columns that keep the row (anonymised) when the student is deleted: shared content or staff records that are not
# the student's own data. (table, column) -> why.
ANONYMISED_ON_DELETE = {
    ("canvas_school_policy", "updated_by"): "a school-wide setting; only the name of the last editor is cleared",
    ("class_merge_proposals", "reviewed_by"): "a class merge decision made by staff",
    ("feedback", "reviewed_by"): "the staff member who reviewed the feedback",
    ("classroom_items", "added_by"): "study material added to a class's shared list; the adder is cleared, the class keeps it",
    ("classroom_invites", "created_by"): "an invite sent by the student; the invited person keeps theirs, the sender is cleared",
    ("classroom_activity", "actor_id"): "a class activity line; the actor is cleared",
}
# Tables whose student column is only one of several and that are not the student's own data.
NOT_THE_STUDENTS_DATA = {"canvas_school_policy", "class_merge_proposals", "classroom_items", "classroom_activity"}
# Deleted by code, not by a foreign key: the user_profiles row is keyed by id and removed in _erase_account.
DELETED_BY_CODE = {"visual_cache"}  # on delete set null; auth._remove_visuals deletes the rows and files first


def _sql():
    files = sorted(glob.glob(str(ROOT / "supabase" / "migrations" / "*.sql")) + glob.glob(str(ROOT / "supabase" / "pending" / "*.sql"))) + [str(ROOT / "supabase" / "schema" / "live-2026-11.sql")]
    return "\n".join(pathlib.Path(f).read_text() for f in files)


def user_tables():
    """table -> {column: 'cascade' | 'set null' | None (no foreign key to auth.users)}"""
    text = _sql()
    tables = {}
    for match in re.finditer(r"create table (?:if not exists )?(?:(?:public|analytics)\.)?(\w+)\s*\((.*?)\n\)\s*;", text, re.S | re.I):
        name, body = match.groups()
        columns = tables.setdefault(name, {})
        for column in USER_COLUMNS:
            line = re.search(rf"^\s*{column}\s+uuid[^\n]*", body, re.M)
            if not line:
                continue
            fk = re.search(rf"references auth\.users\s*(?:\(id\))?\s*on delete (cascade|set null)", line.group(0), re.I) \
                or re.search(rf"FOREIGN KEY \({column}\) REFERENCES auth\.users\(id\) ON DELETE (CASCADE|SET NULL)", body, re.I)
            if not fk:  # a foreign key added later with alter table
                fk = re.search(rf"alter table (?:public\.)?{name}\s+add constraint \w+\s+foreign key \({column}\)\s+references auth\.users[^;]*on delete (cascade|set null)", text, re.I | re.S)
            columns[column] = fk.group(1).lower() if fk else None
    return {name: columns for name, columns in tables.items() if columns}


class DeletionCoverage(unittest.TestCase):
    def test_the_scan_finds_the_tables(self):
        tables = user_tables()
        for known in ("study_guides", "feedback", "lectures", "follows", "classroom_members", "usage_events"):
            self.assertIn(known, tables)
        self.assertGreater(len(tables), 50)

    def test_every_user_table_is_deleted_with_the_account(self):
        uncovered = []
        for table, columns in user_tables().items():
            if table in auth._USER_TABLES or table in DELETED_BY_CODE:
                continue
            for column, on_delete in columns.items():
                if on_delete == "cascade" or (table, column) in ANONYMISED_ON_DELETE:
                    continue
                uncovered.append(f"{table}.{column}")
        self.assertEqual(uncovered, [], "These tables keep a student's rows after deleting the account. Give the column a foreign key to "
                         "auth.users with on delete cascade, or add the table to routers/auth.py _USER_TABLES.")

    def test_a_table_without_a_foreign_key_is_not_left_to_cascade(self):
        # _USER_TABLES are deleted by hand; nothing in it should also need the cascade, and none may be misspelled.
        names = user_tables()
        for table in auth._USER_TABLES:
            self.assertIn(table, names)

    def test_storage_the_app_writes_to_is_removed(self):
        # Every bucket the app writes to or a migration creates is cleaned on deletion (checked by calls, like test_account_deletion).
        created = set(re.findall(r"insert into storage\.buckets[^;]*?values\s*\(\s*'([\w-]+)'", _sql(), re.I | re.S))
        self.assertTrue(created)
        buckets = set(account_export.FILE_BUCKETS) | {"visuals"} | created
        db = MagicMock()
        fakes = {name: MagicMock() for name in buckets}
        for name, fake in fakes.items():
            fake.list.side_effect = lambda path, options=None, _n=name: [{"name": f"{_n}.bin", "id": "1"}] if path == "u1" and "/" not in path else []
        db.storage.from_.side_effect = lambda name: fakes[name]
        # visuals are found through the student's note covers (a public url), not a folder listing
        db.table.return_value.select.return_value.eq.return_value.execute.return_value.data = [
            {"url": "https://x/storage/v1/object/public/visuals/u1/cover.png", "files": []}]
        with patch.object(auth, "get_supabase", return_value=db), patch.object(billing, "cancel_subscription_for_deletion"), \
                patch.object(billing, "delete_customer_for_deletion"), patch.object(composio, "disconnect_all", return_value=0):
            auth._erase_account("u1")
        for name in buckets:
            self.assertTrue(fakes[name].remove.called, f"{name} files are not removed on account deletion")

    def test_connected_apps_and_the_payment_record_are_removed(self):
        db = MagicMock()
        order = MagicMock()
        with patch.object(auth, "get_supabase", return_value=db), patch.object(billing, "cancel_subscription_for_deletion"), \
                patch.object(billing, "delete_customer_for_deletion") as customer, patch.object(composio, "disconnect_all", return_value=1) as apps:
            order.attach_mock(apps, "apps")
            order.attach_mock(customer, "customer")
            order.attach_mock(db.auth.admin.delete_user, "login")
            auth._erase_account("u1")
        apps.assert_called_once_with("u1")
        customer.assert_called_once_with("u1")
        self.assertEqual([c[0] for c in order.mock_calls], ["apps", "customer", "login"])  # the irreversible Stripe delete is last but the login


class ExportCoverage(unittest.TestCase):
    def test_every_user_table_is_in_the_download_or_excluded_with_a_reason(self):
        exported = {table for _, table, *_ in account_export.SECTIONS} | {table for _, table, *_ in account_export.OWN_ROWS}
        missing = []
        for table in user_tables():
            if table in exported or table in account_export.EXCLUDED or table in NOT_THE_STUDENTS_DATA:
                continue
            missing.append(table)
        self.assertEqual(missing, [], "Add these tables to services/account_export.py (SECTIONS or OWN_ROWS), or to EXCLUDED with a reason.")

    def test_excluded_tables_say_why(self):
        for table, reason in account_export.EXCLUDED.items():
            self.assertGreater(len(reason), 15, table)
            self.assertNotIn(table, {t for _, t, *_ in account_export.OWN_ROWS})

    def test_every_listed_table_exists(self):
        names = user_tables()
        for _, table, *_ in account_export.OWN_ROWS:
            self.assertIn(table, names, table)
        for table in account_export.EXCLUDED:
            self.assertIn(table, names, table)

    def test_no_secret_column_is_exported(self):
        text = _sql()
        secret = r"(^|_)(token|secret|password|api_key)(_|$)|feed_url|encrypted|relay_links"
        for _, table, _, _, drop in account_export.OWN_ROWS:
            match = re.search(rf"create table (?:if not exists )?(?:public\.)?{table}\s*\((.*?)\n\)\s*;", text, re.S | re.I)
            columns = re.findall(r"^\s*(\w+)\s+\w+", match.group(1), re.M)
            # columns added later: "alter table t add column [if not exists] c ..." (one or several per statement)
            for alter in re.finditer(rf"alter table (?:if exists )?(?:only )?(?:public\.)?{table}\b(.*?);", text, re.S | re.I):
                columns += re.findall(r"add column (?:if not exists )?(\w+)", alter.group(1), re.I)
            for column in columns:
                if re.search(secret, column) and column not in drop:
                    self.fail(f"{table}.{column} looks like a secret and is exported")

    def test_the_secret_scan_sees_columns_added_by_alter_table(self):
        self.assertIn("relay_links", re.findall(r"alter table public\.feedback add column if not exists (\w+)", _sql()))


class ExportContent(unittest.TestCase):
    ANA, BEN = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"

    def setUp(self):
        sys.path.insert(0, str(ROOT / "tests"))
        from fake_supabase import FakeDB
        from unittest.mock import MagicMock
        self.db = FakeDB()
        self.db.rows("feedback").extend([
            {"id": "f1", "user_id": self.ANA, "message": "typo", "attachments": ["a/b.png"], "relay_links": ["https://signed"], "reviewed_by": "staff-1"},
            {"id": "f2", "user_id": self.BEN, "message": "not yours", "attachments": [], "relay_links": []}])
        self.db.rows("follows").extend([
            {"follower_id": self.ANA, "followee_id": self.BEN, "status": "accepted"},
            {"follower_id": self.BEN, "followee_id": self.ANA, "status": "accepted"},
            {"follower_id": self.BEN, "followee_id": "33333333-3333-4333-8333-333333333333", "status": "accepted"}])
        self.db.rows("user_profiles").extend([{"id": self.ANA, "username": "ana"}, {"id": self.BEN, "username": "ben"}])
        self.db.rows("friendships").append({"user_a": self.ANA, "user_b": self.BEN, "status": "accepted"})
        self.db.rows("study_guides").extend([{"id": "g1", "user_id": self.ANA, "title": "mine"}, {"id": "g2", "user_id": self.BEN, "title": "theirs"}])
        self.db.rows("guide_versions").extend([{"guide_id": "g1", "version": 1, "title": "v1", "cards": [], "qa": []},
                                               {"guide_id": "g2", "version": 1, "title": "other", "cards": [], "qa": []}])
        self.db.rows("learning_events").append({"id": "e1", "user_id": self.ANA, "outcome": "correct"})
        self.db.rows("classroom_invites").append({"id": "i1", "invitee_id": self.ANA, "token": "secret-token", "short_code": "ABCDEFGH"})
        self.db.rows("canvas_assignments").append({"user_id": self.ANA, "canvas_assignment_id": "1", "title": "Essay"})
        self.db.storage = MagicMock()
        audio = MagicMock()
        audio.list.side_effect = lambda path, options=None: [{"name": "rec", "id": None}] if path == self.ANA else [{"name": "0.webm", "id": "x"}]
        audio.create_signed_urls.return_value = [{"path": f"{self.ANA}/rec/0.webm", "signedURL": "https://signed/audio"}]
        photos = MagicMock()
        photos.list.return_value = [{"name": "p.jpg", "id": "y"}]
        photos.get_public_url.return_value = "https://public/p.jpg"
        empty = MagicMock()
        empty.list.return_value = []
        buckets = {"lecture-audio": audio, "card-images": photos}
        self.db.storage.from_.side_effect = lambda name: buckets.get(name, empty)

    def test_the_download_has_the_student_s_rows_only_and_no_secrets(self):
        data = account_export.build(self.db, self.ANA)
        self.assertEqual([row["id"] for row in data["feedback"]], ["f1"])
        self.assertNotIn("relay_links", data["feedback"][0])
        self.assertNotIn("reviewed_by", data["feedback"][0])
        self.assertEqual(len(data["follows"]), 2)  # followed and following, not someone else's
        out = next(f for f in data["follows"] if f.get("follower_id") == self.ANA)
        self.assertEqual((out["followee_username"], "followee_id" in out), ("ben", False))
        incoming = next(f for f in data["follows"] if f.get("followee_id") == self.ANA)
        self.assertEqual((incoming["follower_username"], "follower_id" in incoming), ("ben", False))
        self.assertEqual(data["friendships"], [{"user_a": self.ANA, "user_b_username": "ben", "status": "accepted"}])
        self.assertNotIn(self.BEN, str(data["follows"]) + str(data["friendships"]))
        self.assertEqual(data["learning_events"], [{"id": "e1", "user_id": self.ANA, "outcome": "correct"}])
        self.assertEqual(data["canvas_assignments"][0]["title"], "Essay")
        self.assertEqual(data["classroom_invites_received"], [{"id": "i1", "invitee_id": self.ANA}])
        self.assertIn("canvas_tokens", data["not_included"])

    def test_no_other_student_id_appears_anywhere_in_the_download(self):
        import json
        other = "99999999-9999-4999-8999-999999999999"
        db = self.db
        db.rows("user_profiles").append({"id": other, "username": "zed"})
        db.rows("friendships").append({"user_a": self.ANA, "user_b": other, "requested_by": other, "status": "pending"})
        db.rows("user_profiles").append({"id": "44444444-4444-4444-8444-444444444444", "username": "carl"})
        db.rows("friendships").append({"user_a": self.ANA, "user_b": "44444444-4444-4444-8444-444444444444", "requested_by": self.ANA, "status": "pending"})
        db.rows("follows").append({"follower_id": other, "followee_id": self.ANA, "status": "accepted"})
        db.rows("user_blocks").append({"blocker_id": self.ANA, "blocked_id": other})
        db.rows("classroom_invites").append({"id": "i2", "invitee_id": self.ANA, "created_by": other, "token": "t", "short_code": "S"})
        db.rows("shared_set_reports").extend([
            {"id": "r1", "reporter_id": self.ANA, "set_id": None, "target_type": "profile", "target_id": other, "reason": "harassment"},
            {"id": "r2", "reporter_id": self.ANA, "set_id": "s1", "target_type": "guide", "target_id": "g9", "reason": "wrong"}])
        db.rows("notifications").append({"id": 1, "user_id": self.ANA, "kind": "classroom_invite",
                                         "payload": {"actor_id": other, "classroom_id": "c1", "token": "join-secret"}})
        data = account_export.build(db, self.ANA)
        text = json.dumps(data, default=str)
        self.assertNotIn(other, text)
        self.assertNotIn("join-secret", text)
        mine = {f.get("user_b_username") or f.get("user_a_username"): f["requested_by_me"] for f in data["friendships"] if "requested_by_me" in f}
        self.assertEqual((mine["zed"], mine["carl"]), (False, True))
        self.assertEqual(data["blocked_users"][0]["blocked_username"], "zed")
        self.assertIn("zed", [i.get("created_by_username") for i in data["classroom_invites_received"]])
        reports = {r["id"]: r for r in data["shared_set_reports"]}
        self.assertEqual((reports["r1"]["target_username"], "target_id" in reports["r1"]), ("zed", False))
        self.assertEqual(reports["r2"]["target_id"], "g9")  # a guide id is not a person
        self.assertEqual(data["notifications"][0]["payload"], {"classroom_id": "c1", "actor_username": "zed"})

    def test_guide_versions_of_the_student_s_own_guides_are_exported(self):
        data = account_export.build(self.db, self.ANA)
        self.assertEqual([(v["guide_id"], v["title"]) for v in data["guide_versions"]], [("g1", "v1")])

    def test_signed_file_links_last_24_hours(self):
        account_export.build(self.db, self.ANA)
        self.db.storage.from_("lecture-audio").create_signed_urls.assert_called_with([f"{self.ANA}/rec/0.webm"], 24 * 3600)

    def test_stored_files_are_listed_with_links(self):
        files = account_export.build(self.db, self.ANA)["stored_files"]["files"]
        self.assertEqual({(f["bucket"], f["url"]) for f in files},
                         {("lecture-audio", "https://signed/audio"), ("card-images", "https://public/p.jpg")})


if __name__ == "__main__":
    unittest.main()


def test_file_list_pages_past_the_storage_default_of_100():
    """Storage lists 100 entries per call by default; a student with more lectures must still get every file."""


    class Bucket:
        def list(self, path, options=None):
            options = options or {}
            limit, offset = options.get("limit", 100), options.get("offset", 0)
            if path == "u1":
                names = [{"name": f"f{i}", "id": str(i)} for i in range(1500)]
                return names[offset:offset + limit]
            return []

    assert len(account_export._list_files(Bucket(), "u1")) == 1500


class AuditTablesCovered(unittest.TestCase):
    # instructor_requests (#404) and lecture_audio_charges / ai_rate_events (#401) have no foreign key to auth.users.
    def test_they_are_deleted_by_hand(self):
        db = MagicMock()
        with patch.object(auth, "get_supabase", return_value=db), patch.object(billing, "cancel_subscription_for_deletion"), \
                patch.object(billing, "delete_customer_for_deletion"), patch.object(composio, "disconnect_all", return_value=0):
            auth._erase_account("u1")
        deleted = {c.args[0] for c in db.table.call_args_list}
        for table in ("instructor_requests", "lecture_audio_charges", "ai_rate_events"):
            self.assertIn(table, deleted)

    def test_the_student_gets_their_requests_and_recording_minutes(self):
        own = {table for _, table, *_ in account_export.OWN_ROWS}
        self.assertIn("instructor_requests", own)
        self.assertIn("lecture_audio_charges", own)
        self.assertIn("ai_rate_events", account_export.EXCLUDED)


class InstructorMarksRemoved(unittest.TestCase):
    def test_a_deleted_account_leaves_no_instructor_block_on_its_emails(self):
        db = MagicMock()
        requests = MagicMock()
        requests.select.return_value.eq.return_value.execute.return_value.data = [{"email": "Prof@School.edu"}, {"email": "other@school.edu"}]
        blocks = MagicMock()
        tables = {"instructor_requests": requests, "instructor_blocks": blocks}
        db.table.side_effect = lambda name: tables.get(name) or MagicMock()
        db.auth.admin.get_user_by_id.return_value.user.email = "prof@school.edu"
        with patch.object(auth, "get_supabase", return_value=db), patch.object(billing, "cancel_subscription_for_deletion"), \
                patch.object(billing, "delete_customer_for_deletion"), patch.object(composio, "disconnect_all", return_value=0):
            auth._erase_account("u1")
        blocks.delete.return_value.in_.assert_called_once_with("email", ["other@school.edu", "prof@school.edu"])
        # read before the requests themselves are deleted
        names = [c.args[0] for c in db.table.call_args_list]
        self.assertLess(names.index("instructor_blocks"), len(names) - 1 - names[::-1].index("instructor_requests"))

    def test_no_emails_means_no_block_is_touched(self):
        db = MagicMock()
        requests = MagicMock()
        requests.select.return_value.eq.return_value.execute.return_value.data = []
        blocks = MagicMock()
        db.table.side_effect = lambda name: {"instructor_requests": requests, "instructor_blocks": blocks}.get(name) or MagicMock()
        db.auth.admin.get_user_by_id.side_effect = RuntimeError("down")
        with patch.object(auth, "get_supabase", return_value=db), patch.object(billing, "cancel_subscription_for_deletion"), \
                patch.object(billing, "delete_customer_for_deletion"), patch.object(composio, "disconnect_all", return_value=0):
            auth._erase_account("u1")
        blocks.delete.assert_not_called()

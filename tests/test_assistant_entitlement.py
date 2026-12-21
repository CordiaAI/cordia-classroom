"""Cordia Assistant entitlement: Academic Weapon, or an active, past_due or trialing assistant_subscriptions row.

The rule lives in SQL (public.has_cordia_assistant, supabase/migrations/20261221120000_assistant_entitlement.sql) so
Classroom and the Assistant read the same answer. entitlements.assistant_included is its Python mirror. Both run the
same case table (tests/fixtures/assistant_entitlement_cases.json): the Python side always, the SQL side when
CORDIA_PG_DSN points at a throwaway local Postgres (it loads tests/rls/supabase_stub.sql; never a real project).
"""
import json
import os
import re
import shutil
import subprocess
import sys
import unittest
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
os.environ.setdefault("SUPABASE_URL", "http://localhost")
os.environ.setdefault("SUPABASE_KEY", "test")

from services import entitlements  # noqa: E402

NOW = datetime(2026, 12, 21, 12, tzinfo=timezone.utc)
MIGRATION = ROOT / "supabase" / "migrations" / "20261221120000_assistant_entitlement.sql"
CASES = json.loads((ROOT / "tests" / "fixtures" / "assistant_entitlement_cases.json").read_text())["cases"]
TIME_FIELDS = ("pro_trial_started_at", "pro_trial_ends_at", "current_period_end", "trial_ends_at")


def _at(days, now=NOW):
    return None if days is None else (now + timedelta(days=days)).isoformat()


def _row(raw, now=NOW):
    if raw is None:
        return None
    out = {"source": "stripe", "stripe_subscription_id": "sub_x"}
    out.update(raw)
    for field in TIME_FIELDS:
        if field in out:
            out[field] = _at(out[field], now)
    return out


class PythonRuleTests(unittest.TestCase):
    def test_every_case(self):
        with patch.object(entitlements, "_now", return_value=NOW):
            for case in CASES:
                with self.subTest(case["name"]):
                    self.assertEqual(entitlements.assistant_included(_row(case["sub"]), _row(case["addon"])), case["has"])

    def test_classroom_pro_alone_never_includes_it(self):
        # Jude, 2026-12-21: Pro ($4.99) does not include the Assistant.
        self.assertNotEqual(entitlements.PLAN_TIER["classroom_pro"], entitlements.ASSISTANT_TIER)


class SqlMatchesPythonTests(unittest.TestCase):
    """The SQL function spells out the plan ids and statuses; they must stay the ones tier_for uses."""

    def setUp(self):
        self.sql = MIGRATION.read_text()

    def _list_after(self, column):
        match = re.search(rf"{column} in \(([^)]*)\)", self.sql)
        self.assertIsNotNone(match, column)
        return set(re.findall(r"'([a-z_]+)'", match.group(1)))

    def test_plan_ids_are_the_academic_weapon_ones(self):
        weapon_plans = {plan for plan, tier in entitlements.PLAN_TIER.items() if tier == entitlements.ASSISTANT_TIER}
        self.assertEqual(self._list_after(r"s\.plan"), weapon_plans)

    def test_plan_statuses_are_the_paid_ones(self):
        self.assertEqual(self._list_after(r"s\.status"), entitlements.PRO_STATUSES)

    def test_addon_statuses(self):
        self.assertIn("a.status in ('active', 'past_due')", self.sql)
        self.assertIn("a.status = 'trialing'", self.sql)
        self.assertEqual(entitlements.ASSISTANT_ADDON_STATUSES, {"active", "trialing", "past_due"})

    def test_table_is_locked_down(self):
        self.assertIn("alter table public.assistant_subscriptions enable row level security", self.sql)
        self.assertIn("for select to authenticated using (user_id = (select auth.uid()))", self.sql)
        self.assertIn("revoke all on public.assistant_subscriptions from anon, authenticated", self.sql)
        self.assertIn("revoke all on function public.has_cordia_assistant(uuid) from public, anon", self.sql)
        self.assertIn("security definer", self.sql)
        self.assertIn("set search_path = ''", self.sql)
        # Students never write it: no insert/update/delete policy at all.
        self.assertNotRegex(self.sql, r"for (insert|update|delete|all)")

    def test_additive_only(self):
        body = "\n".join(line for line in self.sql.splitlines() if not line.lstrip().startswith("--"))
        self.assertNotRegex(body.lower(), r"\bdrop (table|column|function|view)\b|\brename\b|\balter table public\.(?!assistant_subscriptions)")


class AccessTests(unittest.TestCase):
    def setUp(self):
        entitlements._assistant_fn_missing_until = 0.0
        self.addCleanup(setattr, entitlements, "_assistant_fn_missing_until", 0.0)

    def _db(self, data=None, error=None):
        db = MagicMock()
        call = db.rpc.return_value.execute
        if error:
            call.side_effect = error
        else:
            call.return_value = SimpleNamespace(data=data)
        return db

    def test_reads_the_shared_function(self):
        db = self._db(True)
        with patch.object(entitlements, "get_supabase", return_value=db):
            self.assertEqual(entitlements.assistant_access("u1", "pro"), {"included": True, "via": "addon"})
        db.rpc.assert_called_once_with("has_cordia_assistant", {"p_user_id": "u1"})

    def test_weapon_is_via_plan(self):
        with patch.object(entitlements, "get_supabase", return_value=self._db(True)):
            self.assertEqual(entitlements.assistant_access("u1", "weapon"), {"included": True, "via": "plan"})

    def test_not_included(self):
        with patch.object(entitlements, "get_supabase", return_value=self._db(False)):
            self.assertEqual(entitlements.assistant_access("u1", "free"), {"included": False, "via": None})

    def test_before_the_migration_only_academic_weapon_counts(self):
        for tier, included in (("weapon", True), ("pro", False), ("free", False)):
            with self.subTest(tier), patch.object(entitlements, "get_supabase", return_value=self._db(error=RuntimeError("missing"))):
                self.assertEqual(entitlements.assistant_access("u1", tier)["included"], included)

    def test_a_failed_lookup_is_not_retried_on_every_request(self):
        failing = self._db(error=RuntimeError("missing"))
        with patch.object(entitlements, "get_supabase", return_value=failing):
            entitlements.assistant_access("u1", "pro")
            entitlements.assistant_access("u1", "pro")
        self.assertEqual(failing.rpc.call_count, 1)

    def test_billing_status_carries_it(self):
        with patch.object(entitlements, "subscription_row", return_value={"plan": "academic_weapon", "status": "active"}), \
             patch.object(entitlements, "usage_counts", return_value={f: 0 for f in entitlements.FEATURES}), \
             patch.object(entitlements, "assistant_access", return_value={"included": True, "via": "plan"}) as access:
            status = entitlements.entitlement("u1")
        self.assertEqual(status["assistant"], {"included": True, "via": "plan"})
        access.assert_called_once_with("u1", "weapon")


class CorsTests(unittest.TestCase):
    def test_only_an_https_origin_is_accepted(self):
        import main

        self.assertEqual(main.assistant_cors_origin("https://Assistant.Example.test/"), "https://assistant.example.test")
        for bad in ("http://assistant.example.test", "https://a.test/path", "https://a.test\"x", "", "*"):
            self.assertIsNone(main.assistant_cors_origin(bad), bad)

    def test_the_assistant_app_may_read_the_plan(self):
        from fastapi.testclient import TestClient
        import main

        client = TestClient(main.app)

        def allowed(origin):
            response = client.options("/billing/status", headers={"Origin": origin, "Access-Control-Request-Method": "GET"})
            return response.headers.get("access-control-allow-origin") == origin

        expected = main.assistant_cors_origin(os.getenv("ASSISTANT_ORIGIN") or "https://assistant.cordiaai.io")
        self.assertEqual(main.ASSISTANT_ORIGIN, expected)
        self.assertTrue(allowed(expected))
        self.assertFalse(allowed(expected + ".evil.com"))
        self.assertFalse(allowed(expected.replace("https://", "http://")))


# What the Assistant reads (or writes) in Classroom's data. Renaming or dropping any of it breaks texting.
# Written up in /assistant-split phase 1; keep in step with CordiaAssistant lib/db/supabase-repo.ts.
CONTRACT = {
    "canvas_assignments": ("user_id", "canvas_assignment_id", "canvas_course_id", "title", "due_at", "submitted", "is_exam"),
    "canvas_courses": ("user_id", "canvas_course_id", "name", "course_code", "class_id"),
    "deadline_marks": ("user_id", "item_key", "done", "updated_at"),
    "connector_settings": ("user_id", "connector", "assistant"),
    "study_sessions": ("user_id", "started_at"),
    "folders": ("id", "user_id", "name", "class_id"),
    "study_guides": ("id", "user_id", "title", "folder_id", "external_source_id", "flashcard_progress", "quiz_questions", "study_guide"),
    "user_subscriptions": ("user_id", "plan", "status", "pro_trial_started_at", "pro_trial_ends_at", "source", "current_period_end", "stripe_subscription_id"),
    "assistant_links": ("user_id", "assistant_user_id"),
    "student_memory": ("user_id", "source", "source_ref"),
}


class AssistantContractTests(unittest.TestCase):
    def test_no_migration_drops_or_renames_what_the_assistant_reads(self):
        for path in sorted((ROOT / "supabase" / "migrations").glob("*.sql")):
            text = "\n".join(line for line in path.read_text().splitlines() if not line.lstrip().startswith("--")).lower()
            for table, columns in CONTRACT.items():
                with self.subTest(path.name, table=table):
                    self.assertNotRegex(text, rf"drop table (if exists )?(public\.)?{table}\b")
                    self.assertNotRegex(text, rf"alter table (if exists )?(only )?(public\.)?{table}\s+rename\b")
                    for column in columns:
                        self.assertNotRegex(text, rf"alter table (if exists )?(only )?(public\.)?{table}\b[^;]*\b(drop|rename) column (if exists )?{column}\b")

    def test_the_memory_trigger_on_the_assistant_schema_stays(self):
        text = (ROOT / "supabase" / "migrations" / "20261121130000_student_memory.sql").read_text()
        self.assertIn("on assistant.memory_facts", text)


def _psql(dsn, sql):
    return subprocess.run(["psql", dsn, "-v", "ON_ERROR_STOP=1", "-qAt", "-c", sql], capture_output=True, text=True)


@unittest.skipUnless(os.getenv("CORDIA_PG_DSN") and shutil.which("psql"), "set CORDIA_PG_DSN to a throwaway local Postgres")
class SqlCaseTests(unittest.TestCase):
    """The same cases through the real function, plus who may read what."""

    @classmethod
    def setUpClass(cls):
        cls.dsn = os.environ["CORDIA_PG_DSN"]
        setup = "\n".join([
            (ROOT / "tests" / "rls" / "supabase_stub.sql").read_text(),
            # user_subscriptions predates the migrations folder; the live columns this rule reads.
            """create table if not exists public.user_subscriptions (user_id uuid primary key references auth.users(id) on delete cascade,
               stripe_subscription_id text, plan text default 'free', status text default 'active', current_period_end timestamptz,
               source text not null default 'stripe', pro_trial_started_at timestamptz, pro_trial_ends_at timestamptz);""",
            # Supabase's own auth.uid(): PostgREST sets request.jwt.claims (JSON); older setups set claim.sub.
            """create or replace function auth.uid() returns uuid language sql stable as $$
               select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                               (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;""",
            "drop table if exists public.assistant_subscriptions cascade;",
            MIGRATION.read_text(),
        ])
        result = subprocess.run(["psql", cls.dsn, "-v", "ON_ERROR_STOP=1", "-q"], input=setup, capture_output=True, text=True)
        if result.returncode:
            raise AssertionError(result.stderr)

    def _user(self, case):
        uid = str(uuid.uuid4())
        statements = [f"insert into auth.users (id) values ('{uid}');"]
        for table, raw in (("user_subscriptions", case["sub"]), ("assistant_subscriptions", case["addon"])):
            row = _row(raw, datetime.now(timezone.utc))
            if row is None:
                continue
            if table == "assistant_subscriptions":
                row = {k: v for k, v in row.items() if k not in ("source", "stripe_subscription_id")}
            cols = ", ".join(["user_id", *row])
            vals = ", ".join([f"'{uid}'", *("null" if v is None else "'" + str(v).replace("'", "''") + "'" for v in row.values())])
            statements.append(f"insert into public.{table} ({cols}) values ({vals});")
        result = _psql(self.dsn, "".join(statements))
        self.assertEqual(result.returncode, 0, result.stderr)
        return uid

    def _ask(self, uid, role="service_role", sub="", claims_json=False):
        if claims_json:  # how PostgREST passes the token today: one JSON setting
            claims = json.dumps({"role": role, "sub": sub}) if sub else json.dumps({"role": role})
            setup = f"select set_config('request.jwt.claims', '{claims}', true);"
        else:
            setup = (f"select set_config('request.jwt.claim.role', '{role}', true);"
                     f"select set_config('request.jwt.claim.sub', '{sub}', true);")
        sql = f"begin; set local role {role}; {setup} select public.has_cordia_assistant('{uid}'); commit;"
        result = _psql(self.dsn, sql)
        self.assertEqual(result.returncode, 0, result.stderr)
        return [line for line in result.stdout.split() if line in ("t", "f")][-1] == "t"

    def test_every_case_matches_python(self):
        for case in CASES:
            with self.subTest(case["name"]):
                self.assertEqual(self._ask(self._user(case)), case["has"])

    def test_a_student_asks_only_about_themselves(self):
        weapon = next(c for c in CASES if c["name"] == "Academic Weapon active")
        me, other = self._user(weapon), self._user(weapon)
        for claims_json in (False, True):
            with self.subTest(claims_json=claims_json):
                self.assertTrue(self._ask(me, "authenticated", me, claims_json))
                self.assertFalse(self._ask(other, "authenticated", me, claims_json))
                self.assertTrue(self._ask(other, "service_role", "", claims_json))
        # No sign-in at all (a direct database session): nobody's answer.
        result = _psql(self.dsn, f"select public.has_cordia_assistant('{me}')")
        self.assertEqual(result.stdout.strip(), "f")

    def test_anon_cannot_call_it(self):
        result = _psql(self.dsn, "begin; set local role anon; select public.has_cordia_assistant(gen_random_uuid()); commit;")
        self.assertNotEqual(result.returncode, 0)

    def test_rls_own_row_only_and_no_student_writes(self):
        addon = next(c for c in CASES if c["name"] == "free + add-on active")
        me, other = self._user(addon), self._user(addon)
        def as_student(sql):
            claims = json.dumps({"role": "authenticated", "sub": me})
            return _psql(self.dsn, f"begin; set local role authenticated; select set_config('request.jwt.claims', '{claims}', true); {sql}; commit;")
        seen = as_student("select count(*) from public.assistant_subscriptions")
        self.assertEqual(seen.returncode, 0, seen.stderr)
        self.assertIn("1", seen.stdout.split())
        self.assertNotEqual(as_student(f"insert into public.assistant_subscriptions (user_id, status) values ('{me}', 'active')").returncode, 0)
        self.assertNotEqual(as_student(f"update public.assistant_subscriptions set status = 'active' where user_id = '{other}'").returncode, 0)
        self.assertNotEqual(as_student(f"delete from public.assistant_subscriptions where user_id = '{me}'").returncode, 0)


if __name__ == "__main__":
    unittest.main()

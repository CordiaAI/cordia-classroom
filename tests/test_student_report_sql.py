"""The private student report (supabase/migrations/20261231184000_student_report.sql) on a real, throwaway Postgres.

Every account here is made up. Checks who can read it, what counts as studying, when a window has ended, that a kept
day never changes, and that the undo script removes only what the migration made. Runs where Postgres's server programs
are installed (GitHub's runners have them) and skips elsewhere. Never connects to a real database."""
import glob
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "supabase" / "migrations" / "20261231184000_student_report.sql"
UNDO = ROOT / "supabase" / "oneoff" / "20261231184000_student_report_undo.sql"
BINARIES = sorted(glob.glob("/usr/lib/postgresql/*/bin/initdb"))

BASE = """
create role anon; create role authenticated; create role service_role bypassrls; create role mcp_client;
create schema auth;
create table auth.users (id uuid primary key, email text, created_at timestamptz not null,
  email_confirmed_at timestamptz, phone_confirmed_at timestamptz);
create table public.learning_events (user_id uuid, occurred_at timestamptz, mode text not null, rapid_guess boolean not null default false);
create table public.study_sessions (user_id uuid, started_at timestamptz, session_type text, duration_seconds integer);
create table public.lectures (user_id uuid, created_at timestamptz, duration_ms integer not null default 0);
create table public.usage_events (user_id uuid, created_at timestamptz, feature text);
create table public.app_admins (user_id uuid);
create table public.user_subscriptions (user_id uuid, source text);
"""


def uid(n):
    return f"00000000-0000-4000-8000-{n:012d}"


def student(n, created, email=None, confirmed=True):
    at = f"'{created}+00'"
    return f"insert into auth.users values ('{uid(n)}', '{email or f'person{n}@school.invalid'}', {at}, {at if confirmed else 'null'}, null);"


def answers(n, at, count, mode="learn", rapid=False):
    return f"insert into public.learning_events select '{uid(n)}', '{at}+00', '{mode}', {str(rapid).lower()} from generate_series(1, {count});"


def session(n, at, seconds, kind="read"):
    return f"insert into public.study_sessions values ('{uid(n)}', '{at}+00', '{kind}', {seconds});"


def lecture(n, at, ms=60000):
    return f"insert into public.lectures values ('{uid(n)}', '{at}+00', {ms});"


def tutor(n, at, feature="tutor_agent"):
    return f"insert into public.usage_events values ('{uid(n)}', '{at}+00', '{feature}');"


@unittest.skipUnless(BINARIES, "Postgres's server programs are not installed")
class StudentReport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bin = Path(BINARIES[-1]).parent
        cls.home = tempfile.mkdtemp(prefix="report-pg-")
        # Postgres refuses to run as root.
        cls.user = {"user": "postgres"} if os.geteuid() == 0 else {}
        if cls.user:
            shutil.chown(cls.home, "postgres")
        cls.addClassCleanup(shutil.rmtree, cls.home, True)
        cls._run("initdb", "-D", f"{cls.home}/data", "-U", "owner", "-A", "trust", "--no-sync")
        cls._run("pg_ctl", "-D", f"{cls.home}/data", "-w", "-l", f"{cls.home}/log",
                 "-o", f"-k {cls.home} -c listen_addresses='' -c fsync=off", "start")
        cls.addClassCleanup(cls._run, "pg_ctl", "-D", f"{cls.home}/data", "-m", "immediate", "stop")

    @classmethod
    def _run(cls, program, *args):
        subprocess.run([str(cls.bin / program), *args], check=True, cwd=cls.home, stdout=subprocess.DEVNULL, **cls.user)

    def setUp(self):
        self.db = "t_" + self._testMethodName[-50:]
        self.psql("postgres", f'create database "{self.db}"')
        # Roles belong to the whole server, so they are made once.
        self.sql(BASE if self.psql("postgres", "select count(*) from pg_roles where rolname = 'anon'") == "0"
                 else BASE.split(";", 4)[4])
        self.sql(MIGRATION.read_text())

    def psql(self, database, text, ok=True):
        done = subprocess.run([str(self.bin / "psql"), "-h", self.home, "-U", "owner", "-d", database, "-XAtq", "-v", "ON_ERROR_STOP=1"],
                              input=text, capture_output=True, text=True, cwd=self.home, **self.user)
        if ok and done.returncode:
            raise AssertionError(done.stderr)
        return done.stdout.strip() if ok else done.stderr

    def sql(self, *parts):
        return self.psql(self.db, "\n".join(parts))

    def refused(self, text):
        error = self.psql(self.db, text, ok=False)
        self.assertTrue(error, f"was allowed: {text}")
        return error

    def report(self, as_of, metric, audience="students", month="2026-11-01"):
        """registered|eligible|reached|share|window_status"""
        return self.sql("select registered, eligible, reached, share, window_status from analytics.cohort_report("
                        f"'{as_of}') where metric = '{metric}' and audience = '{audience}' and cohort_month = '{month}'")

    # ------------------------------------------------------------------------------------------------- who can read it
    def test_no_app_role_can_reach_anything(self):
        calls = ["select * from analytics.account_reviews", "select * from analytics.report_snapshots",
                 "select * from analytics.cohort_report('2026-12-01')", "select * from analytics.study_days(now())",
                 "select * from analytics.review_progress('2026-12-01')", "select * from analytics.accounts_to_review()",
                 "select analytics.take_snapshot('2026-12-01')", f"select analytics.review_account('{uid(1)}', 'student')",
                 f"insert into analytics.account_reviews values ('{uid(1)}', 'student')"]
        for role in ("anon", "authenticated", "service_role", "mcp_client"):
            for call in calls:
                self.assertIn("permission denied for schema analytics", self.refused(f"set role {role}; {call};"), (role, call))
        # Closed one by one as well, so a later grant on the schema alone opens nothing.
        self.sql("grant usage on schema analytics to anon, authenticated, service_role, mcp_client;")
        for role in ("anon", "authenticated", "service_role", "mcp_client"):
            for call in calls:
                self.assertIn("permission denied for", self.refused(f"set role {role}; {call};"), (role, call))

    # --------------------------------------------------------------------------------------------- what counts as studying
    def test_one_definition_of_studying(self):
        day0 = "2026-11-01 01:00"
        studied = [answers(1, day0, 5), session(2, day0, 60), session(3, day0, 60, "quiz"), lecture(4, day0), tutor(5, day0),
                   tutor(6, day0, "tutor_tool_open_guide"), tutor(7, day0, "guide_tutor_short")]
        not_studied = [answers(11, day0, 4), answers(12, day0, 50, mode="backfill"), answers(13, day0, 50, rapid=True),
                       session(14, day0, 59), session(15, day0, 900, "other"), lecture(16, day0, 59999), tutor(17, day0, "tutor_crisis_reply"),
                       tutor(19, day0, "tutor_voice_turn"), tutor(20, day0, "tutor_match_check"), tutor(21, day0, "tutor_status"),
                       # Four answers on each of two days are not five in one.
                       answers(18, day0, 4) + answers(18, "2026-11-02 01:00", 4)]
        self.sql(*[student(n, "2026-11-01") for n in (*range(1, 8), *range(11, 22))], *studied, *not_studied)
        self.assertEqual(self.report("2026-12-15", "first_study_24h"), "18|18|7|0.3889|complete")
        self.assertEqual(self.report("2026-12-15", "activated_7d"), "18|18|7|0.3889|complete")

    def test_the_same_rule_decides_a_return(self):
        # A single answer used to count as a return though five were needed at the start.
        self.sql(student(1, "2026-11-01"), student(2, "2026-11-01"), answers(1, "2026-11-08 01:00", 1), answers(2, "2026-11-08 01:00", 5))
        self.assertEqual(self.report("2026-12-15", "returned_day_7"), "2|2|1|0.5000|complete")
        self.assertEqual(self.report("2026-12-15", "returned_week_2"), "2|2|1|0.5000|complete")

    def test_windows_are_elapsed_time_from_sign_up(self):
        joined = "2026-11-01 15:30"
        edges = {1: "2026-11-02 15:29:59", 2: "2026-11-02 15:30", 3: "2026-11-08 15:29:59", 4: "2026-11-08 15:30", 5: "2026-11-09 15:29:59",
                 6: "2026-11-09 15:30", 7: "2026-11-15 15:29:59", 8: "2026-11-15 15:30", 9: "2026-12-01 15:30", 10: "2026-12-02 15:29:59",
                 11: "2026-12-02 15:30", 12: "2026-11-01 15:29:59"}
        self.sql(*[student(n, joined) for n in edges], *[session(n, at, 60) for n, at in edges.items()])
        got = {metric: self.report("2026-12-15", metric).split("|")[2] for metric in
               ("first_study_24h", "activated_7d", "returned_day_7", "returned_week_2", "returned_day_30")}
        self.assertEqual(got, {"first_study_24h": "1", "activated_7d": "3", "returned_day_7": "2", "returned_week_2": "4", "returned_day_30": "2"})

    # ------------------------------------------------------------------------------------------------ when a window has ended
    def test_an_open_window_is_never_counted_as_missed(self):
        self.sql(student(1, "2026-11-01"), student(2, "2026-11-20"), session(1, "2026-11-08", 60))
        self.assertEqual(self.report("2026-11-07", "activated_7d"), "1|0|||not_started")
        self.assertEqual(self.report("2026-11-08", "activated_7d"), "1|1|0||partial")  # the month is not over
        self.assertEqual(self.report("2026-11-09", "returned_day_7"), "1|1|1||partial")
        self.assertEqual(self.report("2026-11-08", "returned_day_7"), "1|0|||not_started")
        self.assertEqual(self.report("2026-12-03", "returned_day_30"), "2|1|0||partial")
        self.assertEqual(self.report("2026-12-20", "returned_day_30"), "2|1|0||partial")
        self.assertEqual(self.report("2026-12-21", "returned_day_30"), "2|2|0|0.0000|complete")

    def test_study_after_the_cutoff_is_not_read_and_a_future_day_is_refused(self):
        self.sql(student(1, "2026-11-01"), session(1, "2026-11-15", 60))
        self.assertEqual(self.sql("select count(*) from analytics.study_days('2026-11-15 00:00+00')"), "0")
        self.assertIn("already started", self.refused("select * from analytics.cohort_report((now() + interval '2 days')::date)"))

    def test_the_answer_does_not_depend_on_the_time_zone(self):
        self.sql(student(1, "2026-11-30 23:30"), session(1, "2026-12-01 01:00", 60))
        rows = {self.sql(f"set timezone = '{zone}'; select md5(string_agg(r::text, ',')) from analytics.cohort_report('2026-12-20') r")
                for zone in ("UTC", "America/New_York", "Pacific/Auckland")}
        self.assertEqual(len(rows), 1)
        self.assertEqual(self.report("2026-12-20", "first_study_24h").split("|")[0], "1")

    def test_answers_before_they_were_logged(self):
        self.sql(student(1, "2026-10-05"), student(2, "2026-10-30"), answers(2, "2026-10-30 01:00", 20), student(3, "2026-09-05"))
        self.assertEqual(self.report("2026-12-20", "twenty_answers_7d", month="2026-10-01"), "2|1|1||not_logged")
        self.assertEqual(self.report("2026-12-20", "twenty_answers_7d", month="2026-09-01"), "1|0|||not_logged")
        note = self.sql("select note from analytics.cohort_report('2026-12-20') where metric = 'activated_7d' and audience = 'students' limit 1")
        self.assertIn("earlier study can be missing", note)

    # ------------------------------------------------------------------------------------------------------- whose numbers
    def test_confirmed_provisional_and_excluded_accounts(self):
        self.sql(*[student(n, "2026-11-01") for n in (1, 2, 3, 4)], student(5, "2026-11-01", confirmed=False),
                 f"select analytics.review_account('{uid(1)}', 'student');", f"select analytics.review_account('{uid(2)}', 'provisional', 'test');",
                 f"select analytics.review_account('{uid(3)}', 'excluded', 'team');")
        got = {audience: self.report("2026-12-15", "activated_7d", audience).split("|")[0]
               for audience in ("confirmed_students", "students", "students_and_provisional")}
        self.assertEqual(got, {"confirmed_students": "1", "students": "2", "students_and_provisional": "3"})
        self.assertEqual(self.sql("select * from analytics.review_progress('2026-12-15')"), "2026-11-01|1|1|1|1|1")
        self.sql(f"select analytics.review_account('{uid(2)}', 'student');")
        self.assertEqual(self.report("2026-12-15", "activated_7d", "confirmed_students").split("|")[0], "2")

    def test_a_plan_given_by_hand_is_not_a_reason(self):
        self.sql(student(1, "2026-11-01"), f"insert into public.user_subscriptions values ('{uid(1)}', 'manual');")
        self.assertEqual(self.sql("select suggestion is null, plan_given_by_hand, status from analytics.accounts_to_review()"), "t|t|not_reviewed")
        self.refused(f"select analytics.review_account('{uid(1)}', 'excluded', 'granted_plan')")
        self.refused(f"select analytics.review_account('{uid(1)}', 'excluded')")

    def test_suggestions_mark_nothing(self):
        emails = {1: ("a@team.invalid", "team"), 2: ("demo@school.invalid", "demo"), 3: ("smoke-1@school.invalid", "monitoring"),
                  4: ("me+test2@school.invalid", "test"), 5: ("protest@school.invalid", ""), 6: ("contest.winner@school.invalid", ""),
                  7: ("demott@school.invalid", ""), 8: ("x@example.com", "test"), 9: ("boss@school.invalid", "team")}
        self.sql(*[student(n, "2026-11-01", email) for n, (email, _) in emails.items()], f"insert into public.app_admins values ('{uid(9)}');")
        rows = dict(line.split("|") for line in self.sql(
            "select right(user_id::text, 1), coalesce(suggestion, '') from analytics.accounts_to_review(array['Team.invalid'])").splitlines())
        self.assertEqual(rows, {str(n): want for n, (_, want) in emails.items()})
        self.assertEqual(self.sql("select count(*) from analytics.account_reviews"), "0")

    # ------------------------------------------------------------------------------------------------------------ snapshots
    def test_a_kept_day_survives_deletions_and_is_never_replaced(self):
        self.sql(student(1, "2026-11-01"), student(2, "2026-11-01"), session(1, "2026-11-01", 60))
        self.assertEqual(self.sql("select analytics.take_snapshot('2026-12-15')"), "12")
        self.sql(f"delete from auth.users where id = '{uid(1)}'")
        kept = "select registered, eligible, reached from analytics.report_snapshots where metric = 'activated_7d' and audience = 'students'"
        self.assertEqual(self.sql(kept), "2|2|1")
        self.assertEqual(self.report("2026-12-15", "activated_7d"), "1|1|0|0.0000|complete")
        self.assertIn("already kept", self.refused("select analytics.take_snapshot('2026-12-15')"))
        self.assertEqual(self.sql(kept), "2|2|1")
        columns = self.sql("select string_agg(column_name, ',') from information_schema.columns where table_schema = 'analytics' and table_name = 'report_snapshots'")
        self.assertNotRegex(columns, "user|email|account")

    def test_deleting_an_account_deletes_its_review(self):
        self.sql(student(1, "2026-11-01"), f"select analytics.review_account('{uid(1)}', 'student');", f"delete from auth.users where id = '{uid(1)}';")
        self.assertEqual(self.sql("select count(*) from analytics.account_reviews"), "0")

    # ------------------------------------------------------------------------------------------------------- apply and undo
    def test_undo_removes_only_what_was_made(self):
        everything = """select md5(string_agg(x, ',' order by x)) from (
          select n.nspname || c.relname || c.relkind::text || coalesce(c.relacl::text, '') x from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
          union all select n.nspname || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname not in ('pg_catalog', 'information_schema')
          union all select nspname || coalesce(nspacl::text, '') from pg_namespace where nspname !~ '^pg_') y"""
        fresh = f"{self.db}_0"
        self.psql("postgres", f'create database "{fresh}"')
        self.psql(fresh, BASE.split(";", 4)[4])
        self.sql(student(1, "2026-11-01"), session(1, "2026-11-01", 60))
        self.assertNotEqual(self.sql(everything), self.psql(fresh, everything))
        self.sql(UNDO.read_text())
        self.assertEqual(self.sql(everything), self.psql(fresh, everything))
        self.assertEqual(self.sql("select count(*) from auth.users, public.study_sessions"), "1")

    def test_undo_stops_when_something_else_is_there(self):
        self.sql("create table analytics.someone_elses (id integer);")
        self.assertIn("other objects depend on it", self.refused(UNDO.read_text()))
        self.assertEqual(self.sql("select count(*) from pg_tables where schemaname = 'analytics'"), "3")

    def test_applying_twice_changes_nothing(self):
        self.sql(student(1, "2026-11-01"), f"select analytics.review_account('{uid(1)}', 'student');")
        self.assertIn("already exists", self.refused(MIGRATION.read_text()))
        self.assertEqual(self.sql("select count(*) from analytics.account_reviews"), "1")


class UndoScript(unittest.TestCase):
    def test_it_never_cascades(self):
        lines = [line for line in UNDO.read_text().splitlines() if line.startswith("drop ")]
        self.assertTrue(lines and all(line.endswith(" restrict;") for line in lines))


if __name__ == "__main__":
    unittest.main()

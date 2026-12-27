"""A small in-memory stand-in for the supabase-py query builder, for route tests."""
import copy
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

DEFAULTS = {
    "schools": {"email_domains": []},
    "classes": {"display_name": "", "sharing_blocked": False},
    "shared_sets": {"version": 1, "status": "visible", "visibility": "private", "card_count": 0},
    "shared_set_reports": {"status": "open"},
    "canvas_connections": {"status": "connected", "sync_paused": False},
    "canvas_courses": {"imported": False, "topic_summary": ""},
    "class_merge_proposals": {"status": "pending"},
    "copyright_takedowns": {"status": "received"},
    "study_blocks": {"status": "planned", "kind": "work", "step_id": None},
    "assignment_steps": {"done": False, "done_at": None},
}
# bigserial ids: 1, 2, 3, ...
SERIAL_TABLES = {"notifications", "social_rate_events"}
ID_TABLES = {"schools", "classes", "class_terms", "folders", "study_guides", "tutor_chats", "shared_sets", "shared_set_reports",
             "class_merge_proposals", "copyright_takedowns", "instructor_blocks", "instructor_requests", "canvas_activity",
             "assignment_steps", "study_blocks", "generation_jobs", "lectures", "classrooms", "classroom_invites"}


class FakeDB:
    def __init__(self):
        self.tables = {}
        self.auth = SimpleNamespace(admin=SimpleNamespace(get_user_by_id=self._no_user))
        self._clock = 0

    def _no_user(self, _user_id):
        raise LookupError("no auth in tests")

    def rows(self, name):
        return self.tables.setdefault(name, [])

    def table(self, name):
        return Query(self, name)


def _value(row, key):
    """A column, or a JSON field read with Postgres' arrow ("stats->>auto" is text, like PostgREST)."""
    if "->>" not in key:
        return row.get(key)
    column, field = key.split("->>", 1)
    value = (row.get(column) or {}).get(field)
    return None if value is None else str(value).lower() if isinstance(value, bool) else str(value)


class Query:
    def __init__(self, db, name):
        self.db, self.name = db, name
        self.filters, self.op, self.payload = [], "select", None
        self._order, self._limit, self.on_conflict, self.columns = None, None, None, None

    # filters
    def select(self, columns="*", count=None, **_kwargs):
        self.op, self.count = "select", count
        self.columns = None if columns.strip() == "*" else [c.strip() for c in columns.split(",")]
        return self

    def eq(self, key, value):
        self.filters.append(lambda r: _value(r, key) == value)
        return self

    def like(self, key, pattern):
        prefix = pattern.rstrip("%")
        self.filters.append(lambda r: str(r.get(key) or "").startswith(prefix))
        return self

    def neq(self, key, value):
        self.filters.append(lambda r: r.get(key) != value)
        return self

    def is_(self, key, value):
        self.filters.append(lambda r: r.get(key) is None if value in (None, "null") else r.get(key) == value)
        return self

    @property
    def not_(self):
        """`.not_.is_(key, "null")`: the next filter, negated."""
        query = self

        class Negated:
            def is_(self, key, value):
                query.filters.append(lambda r: not (r.get(key) is None if value in (None, "null") else r.get(key) == value))
                return query

            def in_(self, key, values):
                values = list(values)
                query.filters.append(lambda r: r.get(key) not in values)
                return query

        return Negated()

    def in_(self, key, values):
        values = list(values)
        self.filters.append(lambda r: r.get(key) in values)
        return self

    def lt(self, key, value):
        self.filters.append(lambda r: r.get(key) is not None and str(r.get(key)) < str(value))
        return self

    def gte(self, key, value):
        self.filters.append(lambda r: r.get(key) is not None and str(r.get(key)) >= str(value))
        return self

    def lte(self, key, value):
        self.filters.append(lambda r: _value(r, key) is not None and str(_value(r, key)) <= str(value))
        return self

    def ilike(self, key, pattern):
        needle = pattern.strip("%").lower()
        starts = not pattern.startswith("%")
        self.filters.append(lambda r: (str(r.get(key) or "").lower().startswith(needle) if starts else needle in str(r.get(key) or "").lower()))
        return self

    def text_search(self, _column, words, _options=None):
        """search_doc, near enough: every word is somewhere in the row's texts (Postgres also ignores word endings)."""
        texts = ("title", "notes", "study_guide", "content", "transcript", "analysis")
        self.filters.append(lambda r: all(word in " ".join(str(r.get(key) or "") for key in texts).lower() for word in words.lower().split()))
        return self

    def order(self, key, desc=False):
        self._order = (key, desc)
        return self

    def limit(self, n):
        self._limit = n
        return self

    def range(self, start, end):
        # PostgREST paging: rows start..end inclusive.
        self._offset, self._limit = start, end - start + 1
        return self

    # writes
    def insert(self, payload, **_kwargs):
        self.op, self.payload = "insert", payload
        return self

    def upsert(self, payload, on_conflict=None, ignore_duplicates=False, **_kwargs):
        self.op, self.payload, self.on_conflict, self.ignore = "upsert", payload, on_conflict, ignore_duplicates
        return self

    def update(self, payload):
        self.op, self.payload = "update", payload
        return self

    def delete(self, count=None, returning=None):
        """returning=minimal answers no rows (only the count, when one is asked for), like PostgREST."""
        self.op, self.count = "delete", count
        self.minimal = str(getattr(returning, "value", returning) or "") == "minimal"
        return self

    def _match(self, row):
        return all(f(row) for f in self.filters)

    def _new(self, row):
        row = {**DEFAULTS.get(self.name, {}), **copy.deepcopy(row)}
        if self.name in SERIAL_TABLES and not row.get("id"):
            row["id"] = 1 + max((r.get("id") or 0 for r in self.db.rows(self.name)), default=0)
        if self.name in ID_TABLES and not row.get("id"):
            row["id"] = str(uuid.uuid4()) if self.name != "canvas_activity" else len(self.db.rows(self.name)) + 1
        if "created_at" not in row:
            self.db._clock += 1
            # Yesterday, not a fixed date: routes that keep "the last 30 days" would otherwise start
            # dropping these rows once the calendar passes that date (it did on 2026-11-14).
            day = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%d")
            row["created_at"] = f"{day}T00:00:{self.db._clock % 60:02d}+00:00"
        return row

    def execute(self):
        rows = self.db.rows(self.name)
        if self.op == "select":
            out = [copy.deepcopy(r) for r in rows if self._match(r)]
            if self._order:
                key, desc = self._order
                out.sort(key=lambda r: (r.get(key) is None, str(r.get(key) or "")), reverse=desc)
            total = len(out)
            offset = getattr(self, "_offset", 0)
            out = out[offset: offset + self._limit] if self._limit else out[offset:]
            if self.columns:
                out = [{c: r.get(c) for c in self.columns} for r in out]
            return SimpleNamespace(data=out, count=total if getattr(self, "count", None) else None)
        if self.op == "insert":
            items = self.payload if isinstance(self.payload, list) else [self.payload]
            made = [self._new(r) for r in items]
            rows.extend(made)
            return SimpleNamespace(data=copy.deepcopy(made))
        if self.op == "upsert":
            items = self.payload if isinstance(self.payload, list) else [self.payload]
            keys = (self.on_conflict or "id").split(",")
            out = []
            for item in items:
                found = next((r for r in rows if all(r.get(k) == item.get(k) for k in keys)), None)
                if found and getattr(self, "ignore", False):
                    continue
                if found:
                    found.update(copy.deepcopy(item))
                    out.append(copy.deepcopy(found))
                else:
                    made = self._new(item)
                    rows.append(made)
                    out.append(copy.deepcopy(made))
            return SimpleNamespace(data=out)
        if self.op == "update":
            out = []
            for r in rows:
                if self._match(r):
                    r.update(copy.deepcopy(self.payload))
                    out.append(copy.deepcopy(r))
            return SimpleNamespace(data=out)
        if self.op == "delete":
            gone = [r for r in rows if self._match(r)]
            self.db.tables[self.name] = [r for r in rows if not self._match(r)]
            return SimpleNamespace(data=[] if getattr(self, "minimal", False) else gone,
                                   count=len(gone) if getattr(self, "count", None) else None)
        raise AssertionError(self.op)


def route_patches(modules, who, db):
    """patch() objects so route tests sign in through `who` (header -> user id) and read `db`:
    access.py, which every social route checks through, plus routers.<m> for each module that
    still imports get_user_id / get_supabase itself."""
    import importlib
    from unittest.mock import patch
    out = [patch("access.get_user_id", side_effect=who), patch("access.get_supabase", return_value=db)]
    for name in modules:
        module = importlib.import_module(f"routers.{name}")
        if hasattr(module, "get_user_id"):
            out.append(patch(f"routers.{name}.get_user_id", side_effect=who))
        if hasattr(module, "get_supabase"):
            out.append(patch(f"routers.{name}.get_supabase", return_value=db))
    return out

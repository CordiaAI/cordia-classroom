"""A student's school resolves to one existing school, never a new one (R1e)."""
import pathlib
import sys
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

from fake_supabase import FakeDB  # noqa: E402
from routers import classes  # noqa: E402
from services.class_db import normalize_school_name, resolve_school  # noqa: E402

SPELLINGS = ["South Alabama", "University of South Alabama", "south alabama", "The University of South Alabama"]


def production_like(with_aliases=True):
    db = FakeDB()
    row = {"name": "University of South Alabama", "email_domains": ["southalabama.edu"]}
    if with_aliases:
        row["aliases"] = ["USA", "South Alabama"]
    south = db.table("schools").insert(row).execute().data[0]
    db.table("schools").insert({"name": "USA", "email_domains": []}).execute()
    db.table("schools").insert({"name": "Usaonline", "email_domains": []}).execute()
    db.table("schools").insert({"name": "Cordia Demo", "email_domains": []}).execute()
    return db, south["id"]


class ResolveSchoolTests(unittest.TestCase):
    def test_normalize(self):
        self.assertEqual({normalize_school_name(s) for s in SPELLINGS}, {"south alabama"})
        self.assertEqual(normalize_school_name("The  University of South Alabama."), "south alabama")

    def test_four_spellings_and_jagmail_email_give_one_school(self):
        db, south = production_like()
        for text in SPELLINGS:
            self.assertEqual(resolve_school(db, "", text)["id"], south, text)
        self.assertEqual(resolve_school(db, "student@jagmail.southalabama.edu", "")["id"], south)
        self.assertEqual(resolve_school(db, "student@jagmail.southalabama.edu", "Somewhere Else")["id"], south, "email first")

    def test_names_resolve_without_the_aliases_column(self):
        db, south = production_like(with_aliases=False)
        for text in SPELLINGS[1:]:  # "South Alabama" only matches the full name via normalization too
            self.assertEqual(resolve_school(db, "", text)["id"], south, text)
        self.assertEqual(resolve_school(db, "", "South Alabama")["id"], south)

    def test_missing_aliases_column_reads_as_empty(self):
        db, south = production_like()
        real = db.table

        def table(name):
            query = real(name)
            original = query.select

            def select(columns="*", **kwargs):
                if name == "schools" and "aliases" in columns:
                    raise RuntimeError("column schools.aliases does not exist")
                return original(columns, **kwargs)
            query.select = select
            return query
        with patch.object(db, "table", table):
            self.assertEqual(resolve_school(db, "", "south alabama")["id"], south)

    def test_no_match_returns_none_and_creates_nothing(self):
        db, _ = production_like()
        before = len(db.rows("schools"))
        self.assertIsNone(resolve_school(db, "kid@gmail.com", "Hogwarts"))
        self.assertIsNone(resolve_school(db, "", ""))
        self.assertEqual(len(db.rows("schools")), before)

    def test_ambiguous_match_is_none(self):
        db, _ = production_like()
        db.table("schools").insert({"name": "South Alabama", "email_domains": []}).execute()  # second school, same normalized name
        self.assertIsNone(resolve_school(db, "", "south alabama"))


class RouteTests(unittest.TestCase):
    def call(self, db, email, university):
        db.table("user_profiles").insert({"id": "u1", "email": email, "university": university}).execute()
        with patch.object(classes, "get_user_id", return_value="u1"), patch.object(classes, "get_supabase", return_value=db):
            return classes.resolve_my_school("Bearer x")

    def test_route_returns_id_and_name_and_never_writes(self):
        db, south = production_like()
        before = len(db.rows("schools"))
        out = self.call(db, "", "The University of South Alabama")
        self.assertEqual(out, {"school": {"school_id": south, "name": "University of South Alabama"}})
        self.assertEqual(len(db.rows("schools")), before)

    def test_route_null_when_nothing_matches(self):
        db, _ = production_like()
        self.assertEqual(self.call(db, "a@gmail.com", "Nowhere College"), {"school": None})


if __name__ == "__main__":
    unittest.main()

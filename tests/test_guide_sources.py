"""Source view: the text of each page or slide a guide was made from (services/guide_sources.py). It is the owner's
only, and nothing about it may stop a guide from being made or opened."""
import io
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
os.environ.setdefault("SUPABASE_URL", "https://example.supabase.co")
os.environ.setdefault("SUPABASE_KEY", "test-key")

from fastapi import HTTPException  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from pptx import Presentation  # noqa: E402

import main  # noqa: E402
import rate_limit  # noqa: E402
from fake_supabase import FakeDB, route_patches  # noqa: E402
from routers import guides, jobs, materials  # noqa: E402
from services import file_extraction as files, generation_jobs, guide_sources  # noqa: E402

ANA = "aaaaaaaa-0000-4000-8000-000000000001"
BEN = "bbbbbbbb-0000-4000-8000-000000000002"
GUIDE = "10000000-0000-4000-8000-000000000001"
BEN_GUIDE = "10000000-0000-4000-8000-000000000002"
IDS = {"ana": ANA, "ben": BEN}


def who(header):
    name = (header or "").split(" ", 1)[-1]
    if name not in IDS:
        raise HTTPException(status_code=401, detail="Sign in")
    return IDS[name]


def deck(*slides) -> bytes:
    show = Presentation()
    for text in slides:
        slide = show.slides.add_slide(show.slide_layouts[5])
        slide.shapes.title.text = text
    out = io.BytesIO()
    show.save(out)
    return out.getvalue()


class Pages(unittest.TestCase):
    def test_slides_come_back_out_of_the_text_exactly(self):
        read = materials.readable_text("u", "week 1.pptx", deck("Cells 🧫 divide", "", "Mitosis"))
        self.assertIn("--- Slide 3 ---", read["text"])
        pages = guide_sources.cut(read["text"], [{"name": "week 1.pptx", **read["pages"]}])
        self.assertEqual(pages, [{"n": 1, "text": "Cells 🧫 divide"}, {"n": 3, "text": "Mitosis"}])

    def test_pdf_text_is_unchanged_and_keeps_its_page_numbers(self):
        with patch.object(files, "open_pdf"), patch.object(files, "pdf_pages", return_value=[(1, "First page"), (4, "Fourth page")]):
            read = materials.readable_text("u", "notes.pdf", b"")
        self.assertEqual(read["text"], "First page\n\nFourth page")
        self.assertEqual([page["n"] for page in guide_sources.cut(read["text"], [{"name": "notes.pdf", **read["pages"]}])], [1, 4])

    def test_a_scan_keeps_the_pdf_s_page_numbers(self):
        text = "--- Page 1 ---\nIntro\n\n--- Page 3 ---\nThe end"
        with patch.object(files, "open_pdf"), patch.object(files, "pdf_pages", return_value=[]), patch.object(materials, "require"), \
                patch.object(materials, "record"), patch.object(files, "pdf_page_scans", return_value=[(2, "a"), (3, "b"), (7, "c")]), \
                patch.object(materials, "transcribe_document_pages", return_value=text) as transcribe:
            read = materials.readable_text("u", "scan.pdf", b"")
        transcribe.assert_called_once_with(["a", "b", "c"])
        self.assertEqual(guide_sources.cut(read["text"], [{"name": "scan.pdf", **read["pages"]}]), [{"n": 2, "text": "Intro"}, {"n": 7, "text": "The end"}])

    def test_other_files_have_no_pages(self):
        self.assertNotIn("pages", materials.readable_text("u", "notes.txt", b"Just some plain notes."))

    def test_several_files_say_which_file_each_page_is_from(self):
        content = "a\n\nOne\n\nb\n\nTwo"
        marks = [{"name": "a.pdf", "kind": "page", "marks": [[1, 3, 6]]}, {"name": "b.pptx", "kind": "slide", "marks": [[1, 11, 14]]}]
        self.assertEqual(guide_sources.cut(content, marks), [{"n": 1, "text": "One", "file": "a.pdf", "kind": "page"}, {"n": 1, "text": "Two", "file": "b.pptx", "kind": "slide"}])

    def test_bad_marks_are_dropped_not_raised(self):
        for bad in (None, "x", [1], [{"kind": "pdf", "marks": [[1, 0, 1]]}], [{"kind": "page", "marks": [["1", 0, 2], [1, 5, 2], [1, -4, 2], [1, 0]]}]):
            self.assertEqual(guide_sources.clean(bad), [])
        overlapping = [{"name": "a", "kind": "page", "marks": [[1, 0, 5], [2, 0, 5], [3, 5, 9]]}]  # text can't be repeated to grow the row
        self.assertEqual(guide_sources.clean(overlapping)[0]["marks"], [[1, 0, 5], [3, 5, 9]])
        self.assertEqual(guide_sources.cut("short", [{"name": "a", "kind": "page", "marks": [[1, 90, 99]]}]), [])
        self.assertEqual(guide_sources.cut("a\x00b", [{"name": "a", "kind": "page", "marks": [[1, 0, 3]]}])[0]["text"], "ab")
        self.assertEqual(guide_sources.clean([{"name": "a\x00\ud800.pdf", "kind": "page", "marks": [[1, 0, 3]]}])[0]["name"], "a.pdf")
        many = [{"name": "a", "kind": "page", "marks": [[n, n * 2, n * 2 + 1] for n in range(1, 900)]}]
        self.assertEqual(len(guide_sources.clean(many)[0]["marks"]), guide_sources.MAX_PAGES)


class Missing:
    """A database where guide_sources doesn't exist yet."""
    def __init__(self, db):
        self.db = db

    def table(self, name):
        if name == "guide_sources":
            raise RuntimeError("PGRST205 Could not find the table")
        return self.db.table(name)


class Kept(unittest.TestCase):
    def setUp(self):
        rate_limit._hits.clear()
        self.db = FakeDB()
        self.db.rows("study_guides").extend([{"id": GUIDE, "user_id": ANA, "title": "Cells"}, {"id": BEN_GUIDE, "user_id": BEN, "title": "Ben's"}])
        self.start(self.db)

    def start(self, db):
        self.patches = route_patches(("guides", "jobs"), who, db)
        for p in self.patches:
            p.start()
            self.addCleanup(p.stop)
        self.client = TestClient(main.app, raise_server_exceptions=False)

    def get(self, path, name="ana"):
        return self.client.get(path, headers={"Authorization": f"Bearer {name}"})

    def test_only_the_owner_reads_it(self):
        self.assertTrue(guide_sources.save(self.db, {"id": GUIDE, "user_id": ANA}, "One", [{"name": "a.pdf", "kind": "page", "marks": [[1, 0, 3]]}]))
        self.assertTrue(self.get(f"/guides/{GUIDE}").json()["guide"]["has_source"])
        self.assertEqual(self.get(f"/guides/{GUIDE}/source").json(), {"source": {"kind": "page", "file_name": "a.pdf", "pages": [{"n": 1, "text": "One"}]}})
        self.assertEqual(self.get(f"/guides/{GUIDE}/source", "ben").json(), {"source": None})
        self.assertEqual(self.get(f"/guides/{GUIDE}/source", "nobody").status_code, 401)
        self.assertFalse(self.get(f"/guides/{BEN_GUIDE}", "ben").json()["guide"]["has_source"])
        self.assertNotIn("has_source", self.get(f"/guides/{GUIDE}?fields=meta").json()["guide"])

    def test_a_guide_opens_before_the_table_exists(self):
        for p in self.patches:
            p.stop()
        self.start(Missing(self.db))
        self.assertFalse(self.get(f"/guides/{GUIDE}").json()["guide"]["has_source"])
        self.assertEqual(self.get(f"/guides/{GUIDE}/source").json(), {"source": None})

    def test_page_text_goes_with_its_guide_even_after_a_merge(self):
        third = "10000000-0000-4000-8000-000000000003"
        for restored in (True, False):
            with self.subTest(restored=restored):
                for rows in self.db.tables.values():
                    rows.clear()
                self.db.rows("study_guides").extend({"id": gid, "user_id": ANA, "title": title, "notes": "", "study_guide": "", "flashcards": [{"front": title, "back": "x"}], "visibility": "private"}
                                                    for gid, title in ((GUIDE, "Cells"), (BEN_GUIDE, "Tides"), (third, "Rome")))
                guide_sources.save(self.db, {"id": GUIDE, "user_id": ANA}, "PAGETEXT", [{"name": "a.pdf", "kind": "page", "marks": [[1, 0, 8]]}])
                ana = {"Authorization": "Bearer ana"}
                merged = self.client.post(f"/guides/{BEN_GUIDE}/merge", json={"other": GUIDE}, headers=ana).json()
                self.assertIn("PAGETEXT", str(self.db.rows("guide_merge_backups")))
                self.db.rows("guide_sources").clear()  # the cascade, which FakeDB doesn't run
                if restored:
                    self.assertEqual(self.client.post(f"/guides/merges/{merged['backup_id']}/restore", headers=ana).status_code, 200)
                    self.assertIn("PAGETEXT", str(self.db.rows("guide_sources")))
                    self.assertNotIn("PAGETEXT", str(self.db.rows("guide_merge_backups")))
                else:  # merged again into a third set, and that one is deleted
                    self.client.post(f"/guides/{third}/merge", json={"other": BEN_GUIDE}, headers=ana)
                    self.assertEqual(self.client.delete(f"/guides/{third}", headers=ana).status_code, 200)
                    self.assertNotIn("PAGETEXT", str(self.db.rows("guide_merge_backups")))

    def test_deleting_a_set_leaves_a_restored_one_alone(self):
        first, second, third = BEN_GUIDE, "10000000-0000-4000-8000-000000000003", GUIDE
        self.db.rows("study_guides").clear()
        self.db.rows("study_guides").extend({"id": gid, "user_id": ANA, "title": title, "notes": "", "study_guide": "", "flashcards": [{"front": title, "back": "x"}], "visibility": "private"}
                                            for gid, title in ((first, "Tides"), (second, "Rome"), (third, "Cells")))
        guide_sources.save(self.db, {"id": third, "user_id": ANA}, "PAGETEXT", [{"name": "a.pdf", "kind": "page", "marks": [[1, 0, 8]]}])
        ana = {"Authorization": "Bearer ana"}
        backup = self.client.post(f"/guides/{first}/merge", json={"other": third}, headers=ana).json()["backup_id"]
        self.client.post(f"/guides/merges/{backup}/restore", headers=ana)
        self.client.post(f"/guides/{second}/merge", json={"other": third}, headers=ana)
        self.db.rows("guide_sources").clear()
        self.assertEqual(self.client.delete(f"/guides/{first}", headers=ana).status_code, 200)
        self.assertIn("PAGETEXT", str(self.db.rows("guide_merge_backups")), "it can still come back out of the second set")

    def run_job(self, db, user_id=ANA, **extra):
        job = {"id": "j1", "user_id": user_id, "source": "app", "title": "Cells",
               "input": {"content": "Cells divide by mitosis.", "title": "Cells", "source_pages": [{"name": "a.pdf", "kind": "page", "marks": [[2, 0, 24]]}], **extra}}
        self.db.rows("generation_jobs").append({**job, "status": "running"})
        built = {"empty": False, "notes": "n", "study_guide": "Q1: a\nA1: b", "flashcards": []}
        with patch.object(generation_jobs, "get_supabase", return_value=db), patch.object(materials, "build_materials", return_value=built), \
                patch("services.entitlements.reserve", return_value="k"), patch("services.entitlements.release"), \
                patch.object(guides, "create_guide", return_value={"id": GUIDE, "user_id": ANA}):
            generation_jobs._run(job)
        return self.db.rows("generation_jobs")[-1]

    def test_a_built_guide_keeps_its_pages_for_the_guide_s_owner(self):
        self.assertEqual(self.run_job(self.db, user_id=BEN)["status"], "done")  # the row's owner is the guide's, whatever the job says
        row = self.db.rows("guide_sources")[0]
        self.assertEqual((row["user_id"], row["guide_id"], row["pages"]), (ANA, GUIDE, [{"n": 2, "text": "Cells divide by mitosis."}]))

    def test_the_guide_is_made_without_the_table_or_with_bad_marks(self):
        self.assertEqual(self.run_job(Missing(self.db))["status"], "done")
        self.assertEqual(self.run_job(self.db, source_pages="nonsense")["status"], "done")
        self.assertEqual(self.db.rows("guide_sources"), [])

    def test_a_request_with_bad_marks_is_still_accepted(self):
        for bad in ("nonsense", [{"kind": "page"}], None):
            body = jobs.StudySetJobRequest(content="Cells divide by mitosis.", title="Cells", source_pages=bad)
            self.assertEqual(body.source_pages, [])


if __name__ == "__main__":
    unittest.main()

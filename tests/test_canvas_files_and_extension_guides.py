"""Canvas Files tab order, hidden images and one parallel listing; extension guides filed to their class and named."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tests"))

from fake_supabase import FakeDB  # noqa: E402
from routers import canvas, guide_save, guides  # noqa: E402
from services import canvas_files, extension_guides  # noqa: E402

USER = "11111111-2222-4333-8444-555555555555"
HOST = "school.instructure.com"


def fixture_files():
    files = [{"id": 100 + i, "display_name": f"stock-photo-{i}.jpg", "size": 900_000, "content-type": "image/jpeg"} for i in range(30)]
    files += [
        {"id": 1, "display_name": "Syllabus.docx", "size": 20_000, "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"},
        {"id": 2, "display_name": "Chapter 2.pdf", "size": 300_000, "content-type": "application/pdf"},
        {"id": 3, "display_name": "Chapter 17.pdf", "size": 300_000, "content-type": "application/pdf"},
        {"id": 4, "display_name": "Chapter 17 deck.pptx", "size": 5_000_000, "content-type": ""},
        {"id": 5, "display_name": "hero.png", "size": 4_000_000, "content-type": "image/png"},
        {"id": 6, "display_name": "Diagram.png", "size": 200_000, "content-type": "image/png"},
        {"id": 7, "display_name": "tiny.png", "size": 3_000, "content-type": "image/png"},
        {"id": 8, "display_name": "Embedded.png", "size": None, "content-type": "image/png"},
    ]
    return files


class ShapeTests(unittest.TestCase):
    def test_documents_and_decks_come_first_and_images_last(self):
        rows = canvas_files.shape(fixture_files())
        names = [r["name"] for r in rows]
        self.assertEqual(names[:4], ["Chapter 17 deck.pptx", "Chapter 2.pdf", "Chapter 17.pdf", "Syllabus.docx"])
        self.assertTrue(all(r["kind"] == "image" for r in rows[4:]))

    def test_small_or_decorative_images_are_hidden_but_kept(self):
        rows = {r["name"]: r for r in canvas_files.shape(fixture_files())}
        self.assertEqual(len(rows), 38)
        self.assertTrue(rows["hero.png"]["hidden"])      # decorative by name
        self.assertTrue(rows["tiny.png"]["hidden"])      # under 50 KB
        self.assertTrue(rows["Embedded.png"]["hidden"])  # size unknown
        self.assertFalse(rows["Diagram.png"]["hidden"])
        self.assertFalse(rows["Chapter 17 deck.pptx"]["hidden"])

    def test_a_file_listed_twice_shows_once_with_the_richer_copy(self):
        rows = canvas_files.shape([{"id": 9, "display_name": "Notes"}, {"id": 9, "display_name": "Notes", "size": 500, "content-type": "application/pdf"}])
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["kind"], "pdf")


class FakeClient:
    def __init__(self, files, linked, files_error=None):
        self._files, self._linked, self._files_error = files, linked, files_error

    def files(self, course_id):
        if self._files_error:
            raise self._files_error
        return list(self._files)

    def linked_files(self, course_id):
        return list(self._linked)


class ListFilesTests(unittest.TestCase):
    def setUp(self):
        canvas_files.forget(USER)
        self.db = FakeDB()
        self.db.rows("canvas_connections").append({"user_id": USER, "canvas_domain": HOST})
        self.db.rows("canvas_courses").append({"user_id": USER, "canvas_course_id": 55, "imported": True})

    def run_list(self, client):
        with patch.object(canvas, "get_user_id", return_value=USER), patch.object(canvas, "get_supabase", return_value=self.db), \
                patch.object(canvas, "_client", return_value=client):
            return canvas.list_files(55, "Bearer x")["files"]

    def test_files_page_and_linked_deck_are_listed_together(self):
        deck = {"id": 4000, "display_name": "Chapter 17 lecture deck.pptx", "size": 9_000_000, "content-type": ""}
        rows = self.run_list(FakeClient(fixture_files()[:30], [deck]))
        self.assertEqual(rows[0]["name"], "Chapter 17 lecture deck.pptx")
        self.assertEqual(sum(1 for r in rows if r["hidden"]), 30)
        self.assertEqual(len(rows), 31)

    def test_a_hidden_files_page_still_lists_linked_files(self):
        deck = {"id": 4000, "display_name": "Deck.pptx"}
        rows = self.run_list(FakeClient([], [deck], files_error=canvas.CanvasDenied("hidden")))
        self.assertEqual([r["id"] for r in rows], [4000])

    def test_second_open_comes_from_the_short_cache(self):
        client = FakeClient([{"id": 1, "display_name": "A.pdf"}], [])
        first = self.run_list(client)
        client._files = []
        self.assertEqual(self.run_list(client), first)


class LinkedFilesTests(unittest.TestCase):
    def test_syllabus_and_page_embeds_are_found_along_with_module_files(self):
        from services.canvas_client import CanvasClient
        client = CanvasClient.__new__(CanvasClient)
        client.modules = lambda course: [{"items": [{"type": "File", "content_id": 1, "title": "Reading.pdf"},
                                                    {"type": "Page", "page_url": "ch-17"}]}]
        client.assignments = lambda course: []
        client.course = lambda course: {"syllabus_body": '<a href="/courses/5/files/3">Syllabus.docx</a>'}
        client._get = lambda path, *a, **k: type("R", (), {"json": lambda self: {"body": '<iframe src="https://x.instructure.com/courses/5/files/2/download"></iframe>'}
                                                           if "/pages/" in path else {"display_name": "Chapter 17 deck.pptx", "size": 10, "content-type": ""}})()
        found = {f["id"]: f["display_name"] for f in client.linked_files(5)}
        self.assertEqual(found, {1: "Reading.pdf", 2: "Chapter 17 deck.pptx", 3: "Syllabus.docx"})


class ExtensionGuideTests(unittest.TestCase):
    def setUp(self):
        self.db = FakeDB()
        self.db.rows("canvas_connections").append({"user_id": USER, "canvas_domain": HOST})
        self.db.rows("canvas_courses").append({"user_id": USER, "canvas_course_id": 7001, "class_id": "class-bus150", "imported": True})
        self.db.rows("canvas_courses").append({"user_id": USER, "canvas_course_id": 7002, "class_id": None, "imported": False})
        self.db.rows("folders").append({"id": "aaaaaaaa-0000-4000-8000-000000000001", "user_id": USER, "name": "BUS 150", "class_id": "class-bus150"})
        self.db.rows("folders").append({"id": "folder-other", "user_id": "someone-else", "name": "BUS 150", "class_id": "class-bus150"})

    def test_canvas_course_in_the_url_finds_the_class_folder(self):
        find = lambda url: extension_guides.class_folder_for_url(self.db, USER, url)
        self.assertEqual(find(f"https://{HOST}/courses/7001/pages/chapter-17"), "aaaaaaaa-0000-4000-8000-000000000001")
        self.assertEqual(find(f"https://{HOST}/courses/7001/files/88?module_item_id=3"), "aaaaaaaa-0000-4000-8000-000000000001")
        self.assertIsNone(find(f"https://{HOST}/courses/7002/pages/x"))          # no class linked
        self.assertIsNone(find(f"https://{HOST}/courses/9999/pages/x"))          # not the student's course
        self.assertIsNone(find("https://evil.example.com/courses/7001/pages/x"))  # not their Canvas site
        self.assertIsNone(find("https://en.wikipedia.org/wiki/Cell"))
        self.assertIsNone(find(None))

    def test_placeholder_titles_are_named_from_the_page(self):
        label = extension_guides.source_label("Slide 1", "Lecture_Deck.pptx", "Chapter 17\n- Leadership styles")
        self.assertEqual(label, "Chapter 17 · Lecture Deck")
        self.assertEqual(extension_guides.source_label("Slide 1", "Slide 2", "text"), None)
        self.assertEqual(extension_guides.source_label("Study guide", "Romantic Era Lieder", "Unit 4 overview"), "Unit 4 · Romantic Era Lieder")
        self.assertEqual(extension_guides.source_label("Slide 1", "Week 3 Contracts", "Week 3 intro"), "Week 3 Contracts")
        self.assertTrue(extension_guides.needs_name("Slide 1"))
        self.assertFalse(extension_guides.needs_name("Exam 2 Review"))

    def test_the_extension_is_known_by_its_origin_or_its_field(self):
        self.assertTrue(extension_guides.is_extension("chrome-extension://abcdef", None))
        self.assertTrue(extension_guides.is_extension("", "extension"))
        self.assertFalse(extension_guides.is_extension("https://classroom.cordiaai.io", None))

    def save(self, origin="", **fields):
        body = {"title": "Slide 1", "notes": "Chapter 17\n- Leadership", "study_guide": "x", "source_url": f"https://{HOST}/courses/7001/files/88",
                "source_type": "webpage", "source_title": "Lecture_Deck.pptx", **fields}
        request = guides.SaveGuideRequest(**body)

        class Http:
            headers = {"origin": origin}

        with patch.object(guides, "get_supabase", return_value=self.db), patch.object(guide_save, "get_supabase", return_value=self.db), \
                patch.object(guide_save, "get_user_id", return_value=USER), \
                patch.object(guides, "start_quiz_warmup"), patch.object(guides.library_index, "invalidate"):
            return guide_save.save_guide(request, Http(), "Bearer x")["guide"]

    def test_older_extension_save_is_filed_named_and_credited(self):
        guide = self.save(origin="chrome-extension://abcdef")
        self.assertEqual(guide["folder_id"], "aaaaaaaa-0000-4000-8000-000000000001")
        self.assertEqual(guide["title"], "Chapter 17 · Lecture Deck")
        self.assertEqual((guide["origin"], guide["origin_client"]), ("extension", "extension"))

    def test_new_extension_field_does_the_same_without_an_origin(self):
        guide = self.save(client="extension")
        self.assertEqual((guide["folder_id"], guide["origin_client"]), ("aaaaaaaa-0000-4000-8000-000000000001", "extension"))

    def test_a_web_save_of_a_canvas_link_is_filed_but_not_credited_to_the_extension(self):
        guide = self.save(origin="https://classroom.cordiaai.io", title="Chapter 17 notes", keep_title=True)
        self.assertEqual(guide["folder_id"], "aaaaaaaa-0000-4000-8000-000000000001")
        self.assertEqual(guide["title"], "Chapter 17 notes")
        self.assertFalse(guide.get("origin"))

    def test_a_chosen_folder_is_never_overridden(self):
        self.db.rows("folders").append({"id": "aaaaaaaa-0000-4000-8000-000000000002", "user_id": USER, "name": "Mine"})
        self.assertEqual(self.save(folder_id="aaaaaaaa-0000-4000-8000-000000000002")["folder_id"], "aaaaaaaa-0000-4000-8000-000000000002")


if __name__ == "__main__":
    unittest.main()

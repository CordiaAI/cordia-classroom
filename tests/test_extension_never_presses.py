"""The extension's side panel never sends a Tutor build press (`tool` in a /chat request body): its only /chat request
is extension/background.js askTutor. A press must carry the material identity its offer issued (material_hash,
routers/chat._picked; review F6b round 4), so a side panel that starts sending one must send that too, and this test
says so when it fails."""
import re
import unittest
from pathlib import Path

EXTENSION = Path(__file__).resolve().parents[1] / "extension"
# A `tool` key in an object literal: tool: ..., "tool": ..., 'tool': ...
TOOL_KEY = re.compile(r"""(?:^|[{,\s])['"]?tool['"]?\s*:""", re.MULTILINE)


class ExtensionNeverPressesTests(unittest.TestCase):
    def test_no_file_under_extension_sends_a_tool(self):
        found = [f"{path.relative_to(EXTENSION)}:{text[:match.start()].count(chr(10)) + 1}"
                 for path in sorted(EXTENSION.rglob("*.js")) if "vendor" not in path.parts
                 for text in [path.read_text(encoding="utf-8", errors="ignore")] for match in TOOL_KEY.finditer(text)]
        self.assertEqual(found, [], "The extension now sends a Tutor build press (`tool`). It must also send the "
                                    "material_hash its offer issued, exactly like the web app (web/lib/useTutorChat.js), "
                                    "and get a route test like test_tutor_tools.RouteTests."
                                    "test_a_press_shaped_like_the_extensions_requests_builds_only_from_that_exact_page.")

    def test_its_only_chat_request_is_the_side_panel_question(self):
        calls = [(path.name, text[:match.start()].count("\n") + 1) for path in sorted(EXTENSION.rglob("*.js")) if "vendor" not in path.parts
                 for text in [path.read_text(encoding="utf-8", errors="ignore")] for match in re.finditer(r"""['"`]/chat['"`]""", text)]
        self.assertEqual([name for name, _line in calls], ["background.js"], calls)
        body = (EXTENSION / "background.js").read_text(encoding="utf-8")
        ask = body[body.index("async function askTutor"):body.index("async function saveStudyGuide")]
        self.assertNotIn("tool", ask)
        self.assertNotIn("material_hash", ask)


if __name__ == "__main__":
    unittest.main()

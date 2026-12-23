"""Every JSON schema the backend sends as structured output stays well inside Anthropic's compile limits.

A real call was refused "Schema is too complex" on 12-23 (a web schema with 23 optional fields, under the documented
24), so the budget here is far below the documented one (Claude 5.5 and earlier: at most 24 optional and 16 union
fields across a request's schemas, every object additionalProperties false, no numeric or length constraints).
Read-only: the crisis check's schema is only measured here, never changed.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from services import chat_titles, llm, tutor_crisis  # noqa: E402

ALLOWED = {"type", "properties", "required", "additionalProperties", "items", "enum", "const", "description"}


def measure(schema):
    found = {"optional": 0, "unions": 0, "depth": 0, "problems": []}

    def walk(node, objects):
        found["problems"] += [f"keyword {key}" for key in node if key not in ALLOWED]
        if isinstance(node.get("type"), list) or "anyOf" in node or "oneOf" in node:
            found["unions"] += 1
        if node.get("type") == "object":
            if node.get("additionalProperties") is not False:
                found["problems"].append("an object without additionalProperties false")
            found["depth"] = max(found["depth"], objects + 1)
            required = set(node.get("required", []))
            for name, child in node.get("properties", {}).items():
                found["optional"] += name not in required
                walk(child, objects + 1)
        if isinstance(node.get("items"), dict):
            walk(node["items"], objects)

    walk(schema, 0)
    return found


SCHEMAS = {
    "tutor_crisis.CHECK_SCHEMA": tutor_crisis.CHECK_SCHEMA,
    "chat_titles.TITLE_SCHEMA": chat_titles.TITLE_SCHEMA,
    "chat_titles.CHECK_SCHEMA": chat_titles.CHECK_SCHEMA,
    "llm.GRADE_SCHEMA": llm.GRADE_SCHEMA,
}


class SchemaLimits(unittest.TestCase):
    def test_every_schema_is_far_inside_the_limits(self):
        for name, schema in SCHEMAS.items():
            with self.subTest(name):
                found = measure(schema)
                self.assertEqual(found["problems"], [])
                self.assertLessEqual(found["optional"], 4)
                self.assertEqual(found["unions"], 0)
                self.assertLessEqual(found["depth"], 3)


if __name__ == "__main__":
    unittest.main()

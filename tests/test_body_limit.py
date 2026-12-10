import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), "backend"))
os.environ.setdefault("SUPABASE_URL", "http://localhost")
os.environ.setdefault("SUPABASE_KEY", "test")

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

import body_limit
import main
from body_limit import BodySizeLimit


def _app():
    app = FastAPI()

    @app.post("/echo")
    async def echo(request: Request):
        return {"size": len(await request.body())}

    app.add_middleware(BodySizeLimit)
    return TestClient(app)


class BodySizeLimitTests(unittest.TestCase):
    def setUp(self):
        self.limit = body_limit.MAX_JSON_BODY
        body_limit.MAX_JSON_BODY = 1024
        self.client = _app()

    def tearDown(self):
        body_limit.MAX_JSON_BODY = self.limit

    def test_small_body_passes(self):
        response = self.client.post("/echo", content=b"x" * 1000)
        self.assertEqual(response.json(), {"size": 1000})

    def test_declared_oversize_is_refused(self):
        response = self.client.post("/echo", content=b"x" * 2000)
        self.assertEqual(response.status_code, 413)

    def test_chunked_oversize_without_content_length_is_refused(self):
        def chunks():
            for _ in range(4):
                yield b"x" * 512

        response = self.client.post("/echo", content=chunks())
        self.assertNotIn("content-length", {k.lower() for k in response.request.headers})
        self.assertEqual(response.status_code, 413)

    def test_real_app_answers_413_with_request_id(self):
        response = TestClient(main.app).post("/stats/beacon", content=b"x" * 2048)
        self.assertEqual(response.status_code, 413)
        self.assertIn("x-request-id", response.headers)


if __name__ == "__main__":
    unittest.main()

"""Request body size cap, enforced on the bytes actually received.

A Content-Length check alone is skipped by a chunked upload (no Content-Length), so this counts
the body as it streams in and stops reading the moment it passes the cap: the oversized request
never sits in memory on the 1 GB machine.
"""

import json

MAX_UPLOAD_BODY = 60 * 1024 * 1024  # multipart uploads (files are capped at 50 MB by read_upload)
MAX_JSON_BODY = 8 * 1024 * 1024  # everything else carries text, never more than a few MB

_TOO_LARGE = json.dumps({"detail": "That upload is too large."}).encode()


class _BodyTooLarge(Exception):
    pass


class BodySizeLimit:
    """Pure ASGI middleware: 413 for a declared or streamed body over the cap."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        headers = dict(scope.get("headers") or [])
        multipart = headers.get(b"content-type", b"").startswith(b"multipart/")
        limit = MAX_UPLOAD_BODY if multipart else MAX_JSON_BODY

        declared = headers.get(b"content-length", b"")
        if declared.isdigit() and int(declared) > limit:
            return await _reply_413(send)

        received = 0
        started = False

        async def counted_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise _BodyTooLarge
            return message

        async def tracked_send(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, counted_receive, tracked_send)
        except _BodyTooLarge:
            if not started:
                await _reply_413(send)


async def _reply_413(send):
    await send({"type": "http.response.start", "status": 413,
                "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(_TOO_LARGE)).encode())]})
    await send({"type": "http.response.body", "body": _TOO_LARGE})

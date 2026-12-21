"""POST /guides: a new guide, filed in the class linked to the Canvas course its source link names, and, when it comes
from the browser extension, credited to it and named from the page or file it was captured from.

Its own module because it reads the Canvas course links (services.extension_guides), and the MCP routes reach
routers/guides.py (its create_guide builds a connected app's study set): MCP code must never reach LMS code
(tests/test_mcp_hardening.py). Nothing MCP reaches imports this module; main.py registers it before routers/guides.py."""
import logging

from fastapi import APIRouter, Header, Request

from auth_utils import get_user_id
from database import get_supabase
from routers import guides
from services import extension_guides

router = APIRouter(prefix="/guides", tags=["guides"])
logger = logging.getLogger(__name__)


@router.post("")
def save_guide(request: guides.SaveGuideRequest, http: Request, authorization: str = Header(default="")):
    user_id = get_user_id(authorization)
    extra = None
    if extension_guides.is_extension(http.headers.get("origin", ""), request.client):
        extra = {"origin": "extension", "origin_client": "extension"}
        if not request.keep_title and extension_guides.needs_name(request.title):
            label = extension_guides.source_label(request.title, request.source_title, request.notes or request.study_guide or "")
            if label:
                request.title, request.keep_title = label, True
    if not request.folder_id:
        try:
            request.folder_id = extension_guides.class_folder_for_url(get_supabase(), user_id, request.source_url)
        except Exception:
            logger.warning("Canvas class lookup failed for a new guide", exc_info=True)
    return {"guide": guides.create_guide(user_id, request, extra)}

"""PATCH /guides/{guide_id}/move: a move, and the Undo of a move that made a shared guide private (feedback F3,
"Now private" with Undo: restore_share puts back the class AND the same share).

Its own module because the Undo reads class membership (services.class_db), and the MCP routes reach
routers/guides.py (its create_guide builds a connected app's study set): MCP code must never reach class or
LMS code (tests/test_mcp_hardening.py). Nothing MCP reaches imports this module; main.py registers it before
routers/guides.py. The plain move is routers/guides.py move_guide, which the Tutor calls too."""
import logging
from typing import Optional

from fastapi import APIRouter, Header, HTTPException

from routers import guides
from services.class_db import is_member
from services.sharing import sync_guide_visibility

router = APIRouter(prefix="/guides", tags=["guides"])
logger = logging.getLogger(__name__)


@router.patch("/{guide_id}/move")
def move_guide(guide_id: str, request: guides.MoveGuideRequest, authorization: str = Header(default="")):
    if not request.restore_share:
        return guides.move_guide(guide_id, request, authorization)
    return undo_move(guide_id, request.folder_id, authorization)


def undo_move(guide_id: str, folder_id: Optional[str], authorization: str) -> dict:
    """Back to folder_id, the class it came from; its share comes back with it when it can. Same owner checks as
    a move (404 for someone else's guide or folder, or a gone guide), and a 404 before anything moves when the
    shared class itself is gone. A restore that fails after the move still answers the move (share_restored false)."""
    user_id, supabase = guides.start_move(guide_id, folder_id, authorization)
    to_restore = _share_to_restore(supabase, user_id, guide_id, folder_id)
    answer = guides.set_folder(supabase, user_id, guide_id, folder_id)
    restored = {"share_restored": False}
    if to_restore:
        try:
            restored = _restore_share(supabase, user_id, guide_id, to_restore)
        except Exception:
            logger.warning("Restoring a share after an undone move failed for guide %s", guide_id, exc_info=True)
    return {**answer, **restored}


def _share_to_restore(supabase, user_id: str, guide_id: str, folder_id: Optional[str]) -> Optional[dict]:
    """Checked BEFORE an Undo moves anything: the caller's shared_sets row that the move made private, which is the
    one still pointing at the class of the folder the guide goes back to. None when there is nothing to
    restore (no such row, the guide goes to no class, or the student shared it elsewhere since).
    404 when that class is gone: the Undo must not half-happen."""
    if not folder_id:
        return None
    folder = (supabase.table("folders").select("class_id").eq("id", folder_id).eq("user_id", user_id).limit(1).execute().data or [None])[0]
    class_id = (folder or {}).get("class_id")
    if not class_id:
        return None
    shared = (supabase.table("shared_sets").select("id,class_id,visibility").eq("guide_id", guide_id).eq("owner_id", user_id).limit(1).execute().data or [None])[0]
    if not shared or shared.get("class_id") != class_id or shared.get("visibility") != "private":
        return None
    if not (supabase.table("classes").select("id").eq("id", class_id).limit(1).execute().data or []):
        raise HTTPException(status_code=404, detail="Class not found")
    return shared


def _restore_share(supabase, user_id: str, guide_id: str, shared: dict) -> dict:
    """Put the share back as it was: the same shared_sets row goes back to class visibility (so its snapshot,
    status and cluster are as they were; an update, never an insert, so two Undos at once can't make two shares),
    and the guide's own visibility follows. Never shares with a class the student is no longer in: then it reports
    which one (`left_class`) and changes nothing."""
    if not is_member(supabase, user_id, shared["class_id"]):
        return {"share_restored": False, "left_class": guides._old_class_label(supabase, user_id, shared["class_id"])}
    supabase.table("shared_sets").update({"visibility": "class"}).eq("id", shared["id"]).eq("owner_id", user_id).execute()
    sync_guide_visibility(supabase, user_id, guide_id, "class")
    return {"share_restored": True}

"""A pressed Tutor button sends back the material identity its offer issued (ChatRequest.material_hash, review F6b
round 4). Route tests that press a button use this to send the hash of what they select, computed the way the server
computes it (routers/chat._picked over the material _load_owned_material reads)."""
from unittest.mock import patch


def with_material_hash(db, user_id: str, payload: dict) -> dict:
    """payload plus the material_hash of the material it selects, when it presses a tool and names no hash itself."""
    if not payload.get("tool") or "material_hash" in payload:
        return payload
    from routers import chat
    fields = {key: value for key, value in payload.items() if key in chat.ChatRequest.model_fields}
    with patch("routers.chat.get_supabase", return_value=db):
        try:
            picked = chat._picked(chat._load_owned_material(chat.ChatRequest(**fields), user_id))
        except Exception:  # not the caller's material: the route answers that itself
            picked = None
    return {**payload, "material_hash": (picked or {}).get("hash")}

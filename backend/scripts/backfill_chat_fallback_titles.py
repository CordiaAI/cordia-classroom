"""Give old chats the cleaned-up fallback title (V8d). No model call, ever.

Before V8d a chat with no model title showed (and often stored) the raw start of its first message ("whars the weather today").
This writes the same cleaned fallback a new chat shows (services/chat_title_fallback.py) to every chat that is:
  not deleted, not renamed by the student, not titled "Check-in", has no crisis reply or crisis message, has messages, and
  whose title is empty or equals the first message as it used to be stored.
A chat with a real title (the model's) is never touched. Crisis chats are only counted (the live rule gives them "Check-in").

  python scripts/backfill_chat_fallback_titles.py                  DRY RUN (the default): counts, a breakdown, 10 examples
  python scripts/backfill_chat_fallback_titles.py --examples-user <uuid>   show that account's real text in the examples too
  python scripts/backfill_chat_fallback_titles.py --apply          writes the titles, in pages

Examples are the smoke account's (CORDIA_SMOKE_USER_ID) and --examples-user's, shown as written; everyone else's appear only
as "[N chars]" before and the fallback after. Ids are printed as 8-character prefixes; emails never. --apply updates title only
(never renamed, never messages) and each UPDATE re-checks the title it read, so a title set since is never overwritten.
Safe to run again: a second run changes 0. Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment (never printed).
"""

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

PAGE = 200
EXAMPLES = 10
ZERO = {"scanned": 0, "no_title": 0, "raw_title": 0, "skipped_crisis": 0, "skipped_renamed": 0, "skipped_check_in": 0,
        "has_real_title": 0, "no_messages": 0, "unchanged": 0, "to_change": 0}


def classify(row: dict, chat_titles, fallback_title) -> tuple[str, str]:
    """(bucket, new title). Pure. bucket: skipped_renamed, skipped_check_in, skipped_crisis, no_messages, has_real_title,
    unchanged, no_title or raw_title (the last two are the ones to change; new title is then the fallback)."""
    messages = row.get("messages") or []
    title = row.get("title") or ""
    if row.get("renamed"):
        return "skipped_renamed", ""
    if title == chat_titles.NEUTRAL_TITLE:
        return "skipped_check_in", ""
    if chat_titles.has_crisis(messages):
        return "skipped_crisis", ""
    if not any(isinstance(m, dict) and m.get("role") == "user" and m.get("text") for m in messages):
        return "no_messages", ""
    new = fallback_title(messages)
    if title and title != chat_titles._raw_title(messages) and title != new:
        return "has_real_title", ""
    if title == new:
        return "unchanged", ""
    return ("no_title" if not title else "raw_title"), new


def first_text(messages) -> str:
    return next((" ".join(str(m.get("text")).split()) for m in messages or [] if isinstance(m, dict) and m.get("role") == "user" and m.get("text")), "")


def shown(row: dict, owners: set, text: str) -> str:
    """The text of an example: as written for an owner account, else only its length."""
    return repr(text) if row.get("user_id") in owners else f"[{len(text)} chars]"


def write(db, row: dict, new: str) -> bool:
    """Title only, and only while the chat is still not renamed, not deleted and has the title it was read with."""
    query = db.table("tutor_chats").update({"title": new}).eq("id", row["id"]).eq("renamed", False).is_("deleted_at", "null")
    current = row.get("title")
    query = query.eq("title", current) if current else (query.is_("title", "null") if current is None else query.eq("title", ""))
    return bool(query.execute().data)


def main(argv=None, db=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--apply", action="store_true", help="write the titles (default: only count)")
    parser.add_argument("--examples-user", default="", help="a user id whose own text may be shown in the examples")
    args = parser.parse_args(argv)

    from services import chat_titles
    from services.chat_title_fallback import fallback_title
    if db is None:
        from database import get_supabase
        db = get_supabase()
    owners = {u for u in (os.environ.get("CORDIA_SMOKE_USER_ID", "").strip(), args.examples_user.strip()) if u}

    totals, written, lost, errors = dict(ZERO), 0, 0, 0
    mine, others, cursor = [], [], ""
    while True:
        query = (db.table("tutor_chats").select("id,user_id,title,renamed,deleted_at,messages")
                 .is_("deleted_at", "null").order("id").limit(PAGE))
        if cursor:
            query = query.gt("id", cursor)
        rows = query.execute().data or []
        if not rows:
            break
        cursor = rows[-1]["id"]
        for row in rows:
            totals["scanned"] += 1
            bucket, new = classify(row, chat_titles, fallback_title)
            totals[bucket] += 1
            if bucket not in ("no_title", "raw_title"):
                continue
            totals["to_change"] += 1
            text = first_text(row.get("messages"))
            line = f"  {str(row['id'])[:8]} {str(row.get('user_id'))[:8]}: {shown(row, owners, row.get('title') or '') if row.get('title') else '(no title)'} -> {new!r}"
            (mine if row.get("user_id") in owners else others).append(line)
            if args.apply:
                try:
                    if write(db, row, new):
                        written += 1
                    else:
                        lost += 1
                except Exception:
                    errors += 1
    print(("APPLY" if args.apply else "DRY RUN (nothing written)") + f": chats scanned {totals['scanned']}")
    print(f"Would change (or changed): {totals['to_change']}")
    for key, label in (("no_title", "no title"), ("raw_title", "title is the raw first message"), ("skipped_crisis", "skipped: crisis"),
                       ("skipped_renamed", "skipped: renamed by the student"), ("skipped_check_in", "skipped: already Check-in"),
                       ("unchanged", "unchanged: the fallback equals the current title"), ("has_real_title", "left alone: has a real title"),
                       ("no_messages", "left alone: no messages")):
        print(f"  {label}: {totals[key]}")
    examples = (mine + others)[:EXAMPLES]
    print(f"Before -> after, {len(examples)} examples (other students' text is hidden: [N chars]):")
    for line in examples:
        print(line)
    if args.apply:
        print(f"Written {written}, lost to a title set since the read {lost}, database errors {errors}.")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())

"""Name the old chats (V8). Run by the owner, never by a builder: --apply calls the paid model and writes production rows.

Before V8 a chat's title was the start of its first message. This gives every chat that still has that title,
was never renamed and is not deleted a model title, the same one a new chat gets (services/chat_titles.py: one
Claude Haiku call from its first exchange that has a subject, and a second, the accuracy check, for a title that passes
the clean checks and the guard; a greeting or small talk is skipped; a crisis
message gets the neutral title without a call; anything unusable leaves the chat as it is).

  python scripts/backfill_chat_titles.py                 dry run (the default): reads, counts, prints the cost
                                                          estimate, calls nothing and writes nothing
  python scripts/backfill_chat_titles.py --apply         names the chats, in batches
  python scripts/backfill_chat_titles.py --apply --limit 200     only the first 200 candidates (try it small first)
  python scripts/backfill_chat_titles.py --apply --after <id>    carry on after the id the last run printed

Safe to stop and run again: a chat that was named is no longer a candidate, and each write only applies while the
chat is still not renamed and still has the title it was read with (a student's rename is never overwritten).
A chat that is live (a Tutor session points at it) is left to the normal path. The log is counts and chat ids
only: no chat text is printed. On Fly:
    fly ssh console -C "python scripts/backfill_chat_titles.py"
    fly ssh console -C "python scripts/backfill_chat_titles.py --apply"
"""

import argparse
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# Claude Haiku 5.5 list price (USD per million tokens), as scripts/eval_tutor_tools.py; one title call is about
# 600 tokens in (the rules and the exchange) and, thinking included, 200 out: rounded up. A title that passes the clean
# checks and the guard gets a second call, the accuracy check (feature chat_title_check): about 1,100 in and 100 out, rounded
# up (as scripts/eval_chat_titles.py CHECK_TOKENS). The estimate counts both for every chat: an upper bound.
PRICE_IN, PRICE_OUT = 0.10, 0.50
TOKENS_IN, TOKENS_OUT = 600, 200
CHECK_IN, CHECK_OUT = 1100, 100
PAGE = 200
GIVE_UP_AFTER = 25  # model failures in a row: stop, something is wrong (the key, the quota)


def cost(chats: int) -> float:
    """The most naming `chats` chats costs: one title call and one accuracy check each."""
    return chats * ((TOKENS_IN + CHECK_IN) / 1e6 * PRICE_IN + (TOKENS_OUT + CHECK_OUT) / 1e6 * PRICE_OUT)


def candidates(rows: list, live_ids: set, chat_titles) -> tuple[list, dict]:
    """(the rows to name, as (row, exchange), and counts of the ones that are not). Pure: nothing is called."""
    counts = {"scanned": 0, "live": 0, "named_or_renamed": 0, "no_subject": 0, "crisis": 0, "candidates": 0}
    found = []
    for row in rows:
        counts["scanned"] += 1
        messages = row.get("messages") or []
        if row["id"] in live_ids:
            counts["live"] += 1
        elif row.get("renamed") or row.get("deleted_at") or not chat_titles.is_provisional(row.get("title"), messages):
            counts["named_or_renamed"] += 1
        else:
            picked = chat_titles.pick_exchange(messages)
            if not picked:
                counts["no_subject"] += 1
            else:
                counts["crisis" if chat_titles.is_crisis(picked[1]) else "candidates"] += 1
                found.append((row, picked))
    return found, counts


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--apply", action="store_true", help="call the model and write the titles (default: only count)")
    parser.add_argument("--limit", type=int, default=0, help="stop after this many chats have been tried (default: all)")
    parser.add_argument("--after", default="", help="carry on after this chat id (the last run printed it)")
    parser.add_argument("--pause", type=float, default=0.2, help="seconds between calls (default 0.2)")
    args = parser.parse_args(argv)

    from database import get_supabase
    from services import chat_titles, models
    from services.tutor_sessions import is_missing_saved_chats_schema
    db = get_supabase()

    if args.apply and not (models.ANTHROPIC and models.LIGHT_MODEL.startswith("claude-haiku")):
        print(f"Stopped: the light tier is {models.LIGHT_MODEL}, not Claude Haiku (ANTHROPIC_API_KEY must be set and "
              f"CLASSROOM_LIGHT_MODEL unset or {models.CLAUDE_HAIKU}). Nothing was called.")
        return 2

    totals = {"scanned": 0, "live": 0, "named_or_renamed": 0, "no_subject": 0, "crisis": 0, "candidates": 0,
              "named": 0, "no_title": 0, "lost_race": 0, "errors": 0}
    cursor, tried, failures_in_a_row, last_tried = args.after, 0, 0, args.after
    while True:
        query = (db.table("tutor_chats").select("id,user_id,title,renamed,deleted_at,messages")
                 .eq("renamed", False).is_("deleted_at", "null").order("id").limit(PAGE))
        if cursor:
            query = query.gt("id", cursor)
        try:
            rows = query.execute().data or []
        except Exception as error:
            if is_missing_saved_chats_schema(error):
                print("The saved-chats migration has not been applied (no `renamed` column): nothing to do.")
                return 1
            raise
        if not rows:
            break
        cursor = rows[-1]["id"]
        live = {r["live_chat_id"] for r in db.table("tutor_sessions").select("live_chat_id")
                .in_("live_chat_id", [r["id"] for r in rows]).execute().data or []}
        found, counts = candidates(rows, live, chat_titles)
        for key, value in counts.items():
            totals[key] += value
        if args.apply:
            for row, (number, ask, answer) in found:
                if args.limit and tried >= args.limit:
                    break
                tried += 1
                last_tried = row["id"]
                with models.as_student(row["user_id"]):  # the usage row is the student's, like a live title
                    title, why = chat_titles.make_title_status(ask, answer)
                if title is None:
                    totals["no_title"] += 1
                    # Only a failed call (an error or a timeout: the key, the quota) counts toward giving up; a model that
                    # finds no subject, or an answer that is rejected, is a normal result.
                    failures_in_a_row = failures_in_a_row + 1 if why == chat_titles.ERROR else 0
                    if failures_in_a_row >= GIVE_UP_AFTER:
                        print(f"Stopped after {GIVE_UP_AFTER} calls in a row failed (the key or the quota?). "
                              f"Carry on with --after {row['id']}")
                        return 3
                    continue
                failures_in_a_row = 0
                try:
                    written = chat_titles.write_title(row["user_id"], row["id"], row.get("title") or "", title)
                except Exception:
                    totals["errors"] += 1
                    continue
                totals["named" if written else "lost_race"] += 1
                time.sleep(max(0.0, args.pause) if title != chat_titles.NEUTRAL_TITLE else 0)
            if args.limit and tried >= args.limit:
                cursor = last_tried  # carry on from the last chat tried, not from the end of the page
            print(f"batch through {cursor}: " + ", ".join(f"{k} {v}" for k, v in totals.items() if v), flush=True)
            if args.limit and tried >= args.limit:
                print(f"Reached --limit {args.limit}. Carry on with --after {cursor}")
                break
        if len(rows) < PAGE:
            break

    calls = totals["candidates"]
    print()
    print("Chats scanned: %(scanned)d" % totals)
    print("  live (left to the normal path): %(live)d, already named or renamed: %(named_or_renamed)d, "
          "no subject yet (greetings only): %(no_subject)d" % totals)
    print("  to name with the model: %(candidates)d; crisis chats given the neutral title, no call: %(crisis)d" % totals)
    print(f"Estimated cost to name them: about ${cost(calls):.2f} for {calls} chats, at most {2 * calls} calls: {calls} title calls "
          f"({TOKENS_IN} tokens in and {TOKENS_OUT} out each) and at most {calls} accuracy checks ({CHECK_IN} in and {CHECK_OUT} out "
          f"each), Claude Haiku 5.5 list price; ${cost(1):.5f} per chat")
    if args.apply:
        print("Named %(named)d, no usable title %(no_title)d, lost to a rename or another write %(lost_race)d, "
              "database errors %(errors)d." % totals)
        print(f"Last chat id reached: {cursor}")
    else:
        print("Dry run: nothing was called and nothing was written. Run again with --apply to name them.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

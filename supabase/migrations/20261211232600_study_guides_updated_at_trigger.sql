-- APPLIED in production (verified 2026-12-13: trigger and function match this file). Runs after 20261211232500_study_guides_updated_at.sql.
--
-- Keeps study_guides.updated_at true on EVERY path that changes a guide (the backend's many update calls, merges, the
-- Tutor's edits and undo, restores, SQL-editor fixes), without each of them having to remember to set it: one BEFORE UPDATE
-- trigger on the row. Until this runs the column just keeps its creation time, and the backend works as it does today.
--
-- What counts as "updated": the guide's CONTENT, title or class, because the Tutor lists "recently updated guides first"
-- so a student can tell which ones changed. The trigger fires only when one of these actually changes value (is distinct
-- from, so saving the same text again is not an update):
--   title, folder_id (moved to another class), notes, study_guide, flashcards, quiz_questions, nclex_questions, version
-- (version goes up in the same change as the content, kept in the list so a version-only write is still counted).
-- It does NOT count what the student does while studying, or what the system derives or changes about sharing, since
-- those would make every guide look "updated" each time it is opened or practised:
--   flashcard_progress, read_progress, practice_state, is_bookmarked    study progress (written on every session)
--   print_items                                                          a cache of the guide's own Q/A, rebuilt on print
--   visibility, attribution, published_at, review_status, hold_reason    sharing and moderation state
--   linked_set_id, linked_set_version, source_*, external_source_id, origin*, search_doc (generated)   bookkeeping
-- A write that sets updated_at itself (none do today) is overwritten when a counted column changed; otherwise it stands.
--
-- Function: security invoker, search_path empty (every name is schema-qualified; now() is pg_catalog), no grants change.
-- Trigger functions are not callable as functions, and the trigger runs as whoever updates the row.
--
-- Check afterwards:
--   select tgname from pg_trigger where tgname = 'study_guides_touch_updated_at' and not tgisinternal;   -- 1 row
--   (in a transaction you roll back) update public.study_guides set read_progress = 0.5 where id = '<guide>' returning updated_at;
--   -- unchanged;  then set title = title || ' ' ... returning updated_at;  -- now()
--
-- Rollback:
-- drop trigger if exists study_guides_touch_updated_at on public.study_guides;
-- drop function if exists public.study_guides_touch_updated_at();
--
-- How to apply: this file carries its own begin; ... commit; and is applied as ONE script (paste it into the SQL editor and
-- run it once, or psql -f). It gives up after 5 seconds instead of queueing behind a lock (set local lock_timeout; creating a
-- trigger needs a brief lock on study_guides): if that happens nothing changed, run it again at a quieter moment.
-- Running it again changes nothing.

begin;

set local lock_timeout = '5s';

create or replace function public.study_guides_touch_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists study_guides_touch_updated_at on public.study_guides;
create trigger study_guides_touch_updated_at
  before update on public.study_guides
  for each row
  when (
    old.title is distinct from new.title
    or old.folder_id is distinct from new.folder_id
    or old.notes is distinct from new.notes
    or old.study_guide is distinct from new.study_guide
    or old.flashcards is distinct from new.flashcards
    or old.quiz_questions is distinct from new.quiz_questions
    or old.nclex_questions is distinct from new.nclex_questions
    or old.version is distinct from new.version
  )
  execute function public.study_guides_touch_updated_at();

commit;

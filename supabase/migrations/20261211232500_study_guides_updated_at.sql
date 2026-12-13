-- APPLIED IN PRODUCTION by Jude 2026-12-11 ~23:25 UTC (SQL editor, as the fix for the 23:19-23:21 UTC Tutor outage:
-- request 23920e270837, routers/chat.py _class_scope ordered study_guides by updated_at and Postgres answered
-- 42703 "column study_guides.updated_at does not exist"). This file records what is live; running it again changes nothing.
--
-- study_guides.updated_at: when the guide last changed. Nullable, default now(): a new guide starts at its creation time
-- (the backend never sets it on insert). The Tutor reads it to list a class's guides "recently updated first"
-- (routers/chat.py, services/tutor_snapshot.py).
-- Nothing maintains it after insert yet: 20261211232600_study_guides_updated_at_trigger.sql (NOT APPLIED) does that.
--
-- The backfill: existing rows get created_at (their last change is not known; "created" is the honest floor).
-- Jude's run backfilled with "where updated_at is null or updated_at > created_at". That form is not safe to re-run
-- once the trigger exists: it would rewrite every guide that has really been edited since. So this file backfills ONLY
-- in the same step that adds the column (a DO block that checks first). Re-running it finds the column and does nothing,
-- and a real later update is never overwritten. Without that guard "where updated_at is null" would also backfill
-- nothing on a fresh run, because "add column ... default now()" fills existing rows with now(), not null.

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'study_guides' and column_name = 'updated_at'
  ) then
    alter table public.study_guides add column updated_at timestamptz default now();
    update public.study_guides set updated_at = created_at where created_at is not null;
  end if;
end $$;

-- Check afterwards:
--   select count(*) from public.study_guides where updated_at is null;   -- 0 (nothing inserts null)
--   select count(*) from public.study_guides where updated_at > now();   -- 0
--
-- Rollback (nothing reads it except the Tutor's ordering, which then fails again: ship the code change first):
-- alter table public.study_guides drop column if exists updated_at;

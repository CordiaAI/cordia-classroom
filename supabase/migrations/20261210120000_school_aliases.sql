-- NOT APPLIED: waiting for owner's OK.
-- R1e: other spellings of a school's name ("South Alabama", "USA"), so a student's profile school text
-- resolves to the one existing school (backend/services/class_db.py resolve_school). The code works with
-- or without this column (a missing column reads as no aliases), so it can be applied any time.
alter table public.schools add column if not exists aliases text[] not null default '{}';

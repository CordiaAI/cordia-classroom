-- Feedback now goes with the account: feedback.user_id gets the same foreign key as every other
-- table of the student's own rows (it had none, so deleting an account left the rows behind; the
-- backend now deletes them by hand too, routers/auth.py). NOT VALID: it applies to new rows and
-- deletes now, without failing on rows left by accounts deleted before this. NOT run by the build:
-- the owner runs it in the SQL editor.

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'feedback_user_id_fkey') then
    alter table public.feedback
      add constraint feedback_user_id_fkey foreign key (user_id) references auth.users(id) on delete cascade not valid;
  end if;
end $$;

-- One-off clean-up of feedback left by accounts deleted before this (optional; review the count first):
--   select count(*) from public.feedback f where not exists (select 1 from auth.users u where u.id = f.user_id);
--   delete from public.feedback f where not exists (select 1 from auth.users u where u.id = f.user_id);
-- Screenshots those rows pointed to stay in the private 'feedback-attachments' bucket under <user id>/ folders
-- of deleted accounts; remove them in Storage after the delete above.

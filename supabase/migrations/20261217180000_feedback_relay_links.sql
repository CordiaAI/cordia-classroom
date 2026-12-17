-- Screenshot links for feedback the team sends from its own accounts (run by the owner in the SQL editor).
--
-- When an account in FEEDBACK_RELAY_USER_IDS (else FEEDBACK_REVIEWER_USER_IDS) sends feedback with
-- screenshots, the backend saves 3-day signed links to them here, so Claude can open the pictures
-- while reading new feedback through the database. Other students' rows keep this empty. The
-- feedback table stays behind the server (no new policies). Until this runs, feedback still saves;
-- the backend logs "feedback relay links not saved".

alter table public.feedback add column if not exists relay_links jsonb not null default '[]'::jsonb;

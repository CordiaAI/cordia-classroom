-- Undoes supabase/migrations/20261230230000_student_report.sql. Run in the SQL editor, as one script.
-- It names each object, never cascades, and stops without changing anything if something else depends on one of them
-- or has been added to the schema. It touches nothing outside the analytics schema.
--
-- This deletes the kept snapshots and the account reviews for good. Save a copy of the snapshots first (totals only):
--   select * from analytics.report_snapshots order by as_of, cohort_month, audience, metric;

begin;

set local lock_timeout = '5s';

drop function analytics.take_snapshot(date) restrict;
drop function analytics.cohort_report(date) restrict;
drop function analytics.study_days(timestamptz) restrict;
drop function analytics.review_progress(date) restrict;
drop function analytics.accounts_to_review(text[]) restrict;
drop function analytics.review_account(uuid, text, text) restrict;
drop table analytics.report_snapshots restrict;
drop table analytics.account_reviews restrict;
drop schema analytics restrict;

commit;

# Private student report

How many students start, study and come back, as totals. It is SQL run in the Supabase SQL editor, by people with a login to the Supabase project. The app, the backend and signed-in accounts can't reach it.

- **Made by:** `supabase/migrations/20261231184000_student_report.sql`, applied in production by hand on 2026-12-31. Don't run it again: it stops with an error because the schema exists.
- **Undo it:** `supabase/oneoff/20261231184000_student_report_undo.sql`
- **Tests:** `tests/test_student_report_sql.py`, on a throwaway Postgres with made-up accounts

This repository is public. Never save an account id, an email, the list of excluded accounts or the report's numbers here.

## What the numbers mean

**A study day** is the one definition behind every number. It is a 24-hour stretch in which the student did at least one of these:

- answered 5 or more questions, not counting quick guesses or imported history
- studied one session of at least 60 seconds (reading, flashcards or a quiz)
- recorded a lecture of at least 60 seconds
- got a Tutor answer, or had the Tutor do something for them, not counting crisis replies

Making a guide is not studying, and neither is opening the app.

Days count from the moment of sign-up, not from midnight. Day 0 is the first 24 hours.

| Metric | Study day needed | Counted once this much time has passed |
| --- | --- | --- |
| `first_study_24h` | day 0 | 1 day |
| `activated_7d` (**the January activation metric**) | any of days 0 to 6 | 7 days |
| `returned_day_7` | day 7 | 8 days |
| `returned_week_2` | any of days 7 to 13 | 14 days |
| `returned_day_30` | day 30 | 31 days |
| `twenty_answers_7d` | 20 answers in days 0 to 6 | 7 days |

`twenty_answers_7d` measures how much someone studied. Nothing shows yet that it predicts coming back.

`eligible` holds only students whose whole window has ended, and `reached` counts only among them. `window_status` says how far to trust a row:

- `not_started`: nobody's window has ended, so `reached` is empty rather than 0.
- `partial`: some windows are open or the month isn't over. `share` stays empty.
- `complete`: every window has ended.
- `not_logged` (`twenty_answers_7d` only): some or all of that month's students joined before answers were recorded.

**Limits.** Answers are logged since 2026-10-29. Students who joined earlier may have studied without a trace, so every number for them can be too low, even in a `complete` row. The `note` column says so on each of those rows. Two small overcounts are possible: the app doesn't flag quick guesses yet, so none are left out today, and a Tutor answer that was cut off still counts. Small months move a lot with one student. The admin page's "D7" means days 6 to 8 and differs from `returned_day_7`.

## Whose numbers

| Audience | Who is counted |
| --- | --- |
| `confirmed_students` | only accounts the owner confirmed as students |
| `students` (the main figure) | those plus accounts nobody has reviewed |
| `students_and_provisional` | those plus accounts that only look like team or test accounts |

Confirmed team, demo, monitoring and test accounts are in none of them. Neither are sign-ups that never confirmed an email or phone. A plan given by hand is not a reason to leave someone out.

## Review the accounts

**Before the first decision,** the pull request that records this change in `supabase/migrations/` must be live. It also tells students in Download my data that `account_reviews` exists and is left out, in wording the owner approves.

Do this in the SQL editor. The result shows emails, so don't export or paste it anywhere.

```sql
-- The list. Put your team's email domains between the quotes.
select * from analytics.accounts_to_review(array['your-domain.com']);

-- One decision. Copy the id from the list.
select analytics.review_account('ACCOUNT-ID', 'excluded', 'team');      -- or 'demo', 'monitoring', 'test'
select analytics.review_account('ACCOUNT-ID', 'provisional', 'test');   -- looks like one, not sure yet
select analytics.review_account('ACCOUNT-ID', 'student');

-- Optional: mark every suggestion as provisional, to decide later. Leaves earlier decisions alone.
select analytics.review_account(user_id, 'provisional', suggestion)
from analytics.accounts_to_review(array['your-domain.com'])
where suggestion is not null and status = 'not_reviewed';

-- How far along you are, by month.
select * from analytics.review_progress(current_date);
```

The SQL editor saves what you type. Delete the snippet when you finish.

## Read it and keep it

```sql
select * from analytics.cohort_report('2027-01-31') where audience = 'students';   -- as of 00:00 UTC that day
select analytics.take_snapshot('2027-01-31');                                      -- keep that day's totals
select * from analytics.report_snapshots order by as_of, cohort_month, audience, metric;
```

Deleting an account removes its history, and a later review can move an account in or out. The same date can then give a different answer, so take a snapshot on the day. A kept day can't be replaced. `taken_at` shows when it was kept.

If a definition changes, raise the `definition` number in `take_snapshot`, so old and new totals are never mixed.

## Undo

Copy the snapshots out first, because the undo script deletes them and the reviews. It names each object, never cascades, and stops without changing anything if something else depends on them.

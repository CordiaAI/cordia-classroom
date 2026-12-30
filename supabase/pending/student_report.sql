-- NOT APPLIED: waiting for the owner's OK. It is kept out of supabase/migrations/ so that merging can't run it. Run in the SQL editor, as one script: it applies completely or not at all.
-- A private report of how many students start, study and come back, as totals only. How to use it, what each number
-- means and how to undo it: docs/ops/student-report.md. Undo script: supabase/pending/student_report_rollback.sql.
--
-- Everything here lives in its own schema, which the Data API does not serve and which no app role can enter:
-- anonymous visitors, signed-in students, connected apps and the backend's service key all get nothing. Only people
-- with a login to the Supabase project can read it, in the SQL editor. No existing table, function or permission changes.
--
-- It stops with an error if a schema with this name already exists, so it can never touch someone else's objects.

begin;

set local lock_timeout = '5s';

create schema analytics;
revoke all on schema analytics from public, anon, authenticated, service_role;

-- What the owner decided about an account. An account with no row has not been reviewed and counts as a student.
--   student      confirmed as a real student
--   provisional  looks like a team, demo, monitoring or test account; the owner has not decided yet
--   excluded     confirmed as one of those; never counted
create table analytics.account_reviews (
  user_id uuid primary key references auth.users (id) on delete cascade,
  status text not null,
  reason text,
  decided_at timestamptz not null default now(),
  constraint account_reviews_status_check check (status in ('student', 'provisional', 'excluded')),
  -- A plan given by hand is not a reason: real students get those too.
  constraint account_reviews_reason_check check (
    case when status = 'student' then reason is null
         else reason is not null and reason in ('team', 'demo', 'monitoring', 'test') end)
);

-- A report as it stood on a day. Deleted accounts and later reviews change what the same question answers later, so
-- the totals are kept. Totals only: no account is named here.
create table analytics.report_snapshots (
  as_of date not null,
  definition smallint not null,
  cohort_month date not null,
  audience text not null,
  metric text not null,
  registered integer not null,
  eligible integer not null,
  reached integer,
  share numeric(5, 4),
  window_status text not null,
  note text,
  taken_at timestamptz not null default now(),
  primary key (as_of, definition, cohort_month, audience, metric)
);

alter table analytics.account_reviews enable row level security;
alter table analytics.report_snapshots enable row level security;

-- The one definition of studying, used for every number below. A day counts when, in the 24 hours it covers, the
-- student did at least one of these:
--   answered 5 or more questions (not quick guesses, not imported history)
--   studied one session of at least 60 seconds (reading, flashcards or a quiz)
--   recorded a lecture of at least 60 seconds
--   got a Tutor answer or had the Tutor do something for them (crisis replies are never counted)
-- Days are counted from the moment of sign-up: day 0 is the first 24 hours, day 7 is hours 168 to 192.
-- Only signed-up accounts with a confirmed email or phone. Nothing at or after `cutoff` is read.
create function analytics.study_days(cutoff timestamptz)
returns table (user_id uuid, signed_up timestamptz, day integer, answers integer, studied boolean)
language sql stable security invoker set search_path = ''
as $$
  with members as (
    select u.id, u.created_at
    from auth.users u
    where u.created_at < cutoff and least(u.email_confirmed_at, u.phone_confirmed_at) < cutoff
  ),
  events as (
    select e.user_id, e.occurred_at as at, true as is_answer
      from public.learning_events e where e.mode <> 'backfill' and not e.rapid_guess
    union all
    select s.user_id, s.started_at, false
      from public.study_sessions s where s.session_type in ('read', 'flashcard', 'quiz') and s.duration_seconds >= 60
    union all
    select l.user_id, l.created_at, false
      from public.lectures l where l.duration_ms >= 60000
    union all
    select t.user_id, t.created_at, false
      from public.usage_events t
      -- tutor_tool_<name>: the Tutor did what was asked (opened a guide, started a quiz). guide_tutor_*: Ask Tutor on a
      -- shared guide. tutor_voice_turn is left out: it is only the transcription, saved before the crisis screen.
      where t.feature in ('tutor_agent', 'tutor_rich', 'tutor_clarify', 'tutor_general', 'tutor_short',
                          'guide_tutor_short', 'guide_tutor_long')
        or starts_with(t.feature, 'tutor_tool_')
  )
  select m.id, m.created_at,
    floor(extract(epoch from e.at - m.created_at) / 86400)::integer as day,
    (count(*) filter (where e.is_answer))::integer,
    count(*) filter (where e.is_answer) >= 5 or bool_or(not e.is_answer)
  from members m
  join events e on e.user_id = m.id and e.at >= m.created_at and e.at < cutoff
  group by m.id, m.created_at, 3;
$$;

-- One row per sign-up month, audience and metric, as of 00:00 UTC on `as_of`.
--   audience       confirmed_students        only accounts the owner confirmed
--                  students                  those plus accounts not reviewed yet (the main figure)
--                  students_and_provisional  those plus the provisional ones (the widest figure)
--   eligible       students whose whole window has ended. Only they are counted in `reached`.
--   window_status  not_started   nobody's window has ended: `reached` is empty, not 0
--                  partial       some windows are still open, or the month is not over: `share` is empty
--                  complete      every window has ended
--                  not_logged    what the metric needs was not recorded for part or all of that month's sign-ups
create function analytics.cohort_report(as_of date)
returns table (cohort_month date, audience text, metric text, registered integer, eligible integer, reached integer,
               share numeric, window_status text, note text)
language plpgsql stable security invoker set search_path = ''
as $$
#variable_conflict use_column
declare
  cutoff timestamptz := (cohort_report.as_of::timestamp at time zone 'UTC');
  answers_since constant timestamptz := '2026-10-29 00:00:00+00';  -- answers were not logged before this
begin
  if cutoff is null or cutoff > now() then
    raise exception 'as_of must be a day that has already started (UTC)';
  end if;
  return query
  with members as (
    select u.id, u.created_at,
      (date_trunc('month', u.created_at at time zone 'UTC'))::date as month,
      coalesce(r.status, 'not_reviewed') as status
    from auth.users u
    left join analytics.account_reviews r on r.user_id = u.id
    where u.created_at < cutoff and least(u.email_confirmed_at, u.phone_confirmed_at) < cutoff
      and coalesce(r.status, '') <> 'excluded'
  ),
  metrics (metric, sort, first_day, last_day, needs_answers) as (values
    ('first_study_24h', 1, 0, 0, false),
    ('activated_7d', 2, 0, 6, false),
    ('twenty_answers_7d', 3, 0, 6, true),
    ('returned_day_7', 4, 7, 7, false),
    ('returned_week_2', 5, 7, 13, false),
    ('returned_day_30', 6, 30, 30, false)
  ),
  audiences (audience, statuses, sort) as (values
    ('confirmed_students', array['student'], 1),
    ('students', array['student', 'not_reviewed'], 2),
    ('students_and_provisional', array['student', 'not_reviewed', 'provisional'], 3)
  ),
  days as (select * from analytics.study_days(cutoff)),
  each_student as (
    select m.id, m.month, m.status, k.metric, k.needs_answers,
      m.created_at + make_interval(secs => 86400 * (k.last_day + 1)) <= cutoff as ended,
      m.created_at >= answers_since as logged,
      case when k.needs_answers then coalesce(sum(d.answers), 0) >= 20
           else coalesce(bool_or(d.studied), false) end as did
    from members m
    cross join metrics k
    left join days d on d.user_id = m.id and d.day between k.first_day and k.last_day
    group by m.id, m.month, m.status, m.created_at, k.metric, k.needs_answers, k.last_day
  ),
  totals as (
    select s.month, a.audience, a.sort as audience_sort, s.metric, s.needs_answers,
      count(*)::integer as registered,
      (count(*) filter (where s.ended and (s.logged or not s.needs_answers)))::integer as eligible,
      (count(*) filter (where s.ended and (s.logged or not s.needs_answers) and s.did))::integer as reached,
      bool_and(s.ended) and (s.month + interval '1 month') at time zone 'UTC' <= cutoff as all_ended,
      bool_and(s.logged) as all_logged
    from each_student s
    join audiences a on s.status = any (a.statuses)
    group by s.month, a.audience, a.sort, s.metric, s.needs_answers
  ),
  labelled as (
    select t.*,
      case when t.needs_answers and not t.all_logged then 'not_logged'
           when t.eligible = 0 then 'not_started'
           when t.all_ended then 'complete'
           else 'partial' end as status
    from totals t
  )
  select l.month, l.audience, l.metric, l.registered, l.eligible,
    case when l.eligible > 0 then l.reached end,
    case when l.status = 'complete' then round(l.reached::numeric / l.eligible, 4) end,
    l.status,
    case when l.needs_answers and not l.all_logged then 'Answers are logged since 2026-10-29. Earlier sign-ups are left out.'
         when not l.all_logged then 'Answers are logged since 2026-10-29, so earlier study can be missing.' end
  from labelled l join metrics k on k.metric = l.metric
  order by l.month, l.audience_sort, k.sort;
end;
$$;

-- How much of each month's sign-ups the owner has reviewed.
create function analytics.review_progress(as_of date)
returns table (cohort_month date, confirmed_students integer, not_reviewed integer, provisional integer, excluded integer,
               never_confirmed_email_or_phone integer)
language sql stable security invoker set search_path = ''
as $$
  select (date_trunc('month', u.created_at at time zone 'UTC'))::date,
    (count(*) filter (where c.confirmed and r.status = 'student'))::integer,
    (count(*) filter (where c.confirmed and r.status is null))::integer,
    (count(*) filter (where c.confirmed and r.status = 'provisional'))::integer,
    (count(*) filter (where c.confirmed and r.status = 'excluded'))::integer,
    (count(*) filter (where not c.confirmed))::integer
  from auth.users u
  left join analytics.account_reviews r on r.user_id = u.id
  cross join lateral (
    select coalesce(least(u.email_confirmed_at, u.phone_confirmed_at) < (as_of::timestamp at time zone 'UTC'), false) as confirmed
  ) c
  where u.created_at < (as_of::timestamp at time zone 'UTC')
  group by 1 order by 1;
$$;

-- Keeps the report for a day. A day that is already kept is refused, never replaced.
create function analytics.take_snapshot(as_of date)
returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  kept integer;
begin
  if exists (select 1 from analytics.report_snapshots s where s.as_of = take_snapshot.as_of and s.definition = 1) then
    raise exception 'The report for % is already kept', take_snapshot.as_of;
  end if;
  insert into analytics.report_snapshots
    (as_of, definition, cohort_month, audience, metric, registered, eligible, reached, share, window_status, note)
  select take_snapshot.as_of, 1, r.cohort_month, r.audience, r.metric, r.registered, r.eligible, r.reached, r.share,
    r.window_status, r.note
  from analytics.cohort_report(take_snapshot.as_of) r;
  get diagnostics kept = row_count;
  return kept;
end;
$$;

-- For the owner's private review. Names accounts, so read it in the SQL editor and never copy it out. `suggestion` is a
-- hint and marks nothing. A plan given by hand is shown for context and is never a reason for a suggestion.
create function analytics.accounts_to_review(team_domains text[] default '{}')
returns table (user_id uuid, email text, signed_up date, status text, reason text, suggestion text, plan_given_by_hand boolean)
language sql stable security invoker set search_path = ''
as $$
  select u.id, u.email::text, (u.created_at at time zone 'UTC')::date, coalesce(r.status, 'not_reviewed'), r.reason,
    case
      when exists (select 1 from public.app_admins a where a.user_id = u.id) then 'team'
      when split_part(lower(u.email), '@', 2) = any (select lower(d) from unnest(team_domains) d) then 'team'
      when lower(u.email) ~ '(^|[._+-])demo([._+-]|[0-9]*@)' then 'demo'
      when lower(u.email) ~ '(^|[._+-])(smoke|monitor|monitoring|uptime)([._+-]|[0-9]*@)' then 'monitoring'
      when lower(u.email) ~ '(^|[._+-])(test|tester|testing|qa)([._+-]|[0-9]*@)' or lower(u.email) ~ '@example\.(com|org|net)$' then 'test'
    end,
    exists (select 1 from public.user_subscriptions p where p.user_id = u.id and p.source = 'manual')
  from auth.users u
  left join analytics.account_reviews r on r.user_id = u.id
  order by (r.status is not null and r.status <> 'provisional'), 6 nulls last, u.created_at desc;
$$;

-- Records one decision. `reason` is team, demo, monitoring or test, and stays empty for a student.
create function analytics.review_account(account uuid, status text, reason text default null)
returns void
language sql security invoker set search_path = ''
as $$
  insert into analytics.account_reviews (user_id, status, reason)
  values (review_account.account, review_account.status, review_account.reason)
  on conflict (user_id) do update set status = excluded.status, reason = excluded.reason, decided_at = now();
$$;

-- Functions are open to everyone when made: close each one.
revoke all on all tables in schema analytics from public, anon, authenticated, service_role;
revoke all on all functions in schema analytics from public, anon, authenticated, service_role;

commit;

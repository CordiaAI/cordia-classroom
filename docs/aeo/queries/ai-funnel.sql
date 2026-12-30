-- Acquisition funnel: sign-ups in the last 7 and 30 days by the channel they came from, and how many of them made a
-- first guide, studied, started a trial and are paying.
--
-- Read-only (a single SELECT). Run it in the Supabase SQL editor, where auth.users is readable. Leaves out everyone in
-- public.app_admins. To leave out test accounts too, add their ids to "excluded" in the editor, and never save an
-- account id in this file: the repository is public.
--
--   recorded   how much is known about where they came from:
--                known                a named channel
--                direct_or_unknown    the browser noted the visit, but nothing said where it came from
--                not_recorded         no note was saved, or it is in the older format (before version 2)
--              Only "known" counts as a source that was found.
--   channel    the latest known channel before sign-up (labels: web/lib/attribution.mjs).
--   source     the fixed name inside that channel, such as chatgpt or google.
--   made_first_guide  made a guide of their own (copies of someone else's guide don't count).
--   studied           any Learn, Quiz or Flashcards activity: an answer in learning_events, a quiz attempt, or a quiz
--                     or flashcard study session. Answers are logged since 2026-10-29.
--   started_trial     started the no-card trial (user_subscriptions.pro_trial_started_at).
--   paying            a Stripe subscription that is active or past_due (Stripe retrying a payment). Trials and plans
--                     given by hand are not paying.
with excluded as (
  select user_id from public.app_admins
),
windows (period, days) as (values ('last 7 days', 7), ('last 30 days', 30)),
signups as (
  select u.id as user_id, u.created_at, p.acquisition
  from auth.users u
  left join public.user_profiles p on p.id = u.id
  where u.created_at >= now() - interval '30 days'
    and not exists (select 1 from excluded x where x.user_id = u.id)
),
cohort as (
  select w.period, w.days, s.user_id,
    case
      when coalesce(s.acquisition ->> 'v', '') <> '2' then 'not_recorded'
      when s.acquisition ->> 'signup_channel' = 'direct_or_unknown' then 'direct_or_unknown'
      else 'known'
    end as recorded,
    case when s.acquisition ->> 'v' = '2' then s.acquisition ->> 'signup_channel' end as channel,
    case when s.acquisition ->> 'v' = '2' then s.acquisition ->> 'signup_source' end as source
  from signups s
  join windows w on s.created_at >= now() - make_interval(days => w.days)
),
flags as (
  select c.*,
    exists (select 1 from public.study_guides g
            where g.user_id = c.user_id and g.forked_from_guide_id is null) as made_first_guide,
    (exists (select 1 from public.learning_events e where e.user_id = c.user_id)
      or exists (select 1 from public.quiz_attempts q where q.user_id = c.user_id)
      or exists (select 1 from public.study_sessions ss
                 where ss.user_id = c.user_id and ss.session_type in ('quiz', 'flashcard'))) as studied,
    exists (select 1 from public.user_subscriptions t
            where t.user_id = c.user_id and t.pro_trial_started_at is not null) as started_trial,
    exists (select 1 from public.user_subscriptions t
            where t.user_id = c.user_id and t.status in ('active', 'past_due')
              and t.source = 'stripe' and t.stripe_subscription_id is not null) as paying
  from cohort c
)
select period, recorded, channel, source,
  count(*) as signups,
  count(*) filter (where made_first_guide) as made_first_guide,
  count(*) filter (where studied) as studied,
  count(*) filter (where started_trial) as started_trial,
  count(*) filter (where paying) as paying
from flags
group by period, days, recorded, channel, source
order by days, signups desc, recorded, channel, source;

-- AI budget: what every AI call costs, one monthly total per student, and a cap per plan.
-- Additive: new tables and functions, two new columns on usage_events.
-- Safe to run before the code ships: nothing reads it until the backend and the web app are deployed.

-- 1. Prices, dollars per million units. The one price list: both servers only write how much was used.
--    long_over / long_times: a prompt above long_over tokens is billed long_times the price (Haiku 5.5).
--    `whisper-*` and `*-transcribe` count milliseconds of audio, `eleven_*` counts characters and `napkin` counts
--    drawings, all in prompt_tokens.
create table if not exists public.ai_prices (
  model text primary key,
  input numeric not null, cached numeric not null, cache_write numeric not null, output numeric not null,
  long_over integer, long_times numeric not null default 1
);
insert into public.ai_prices (model, input, cached, cache_write, output, long_over, long_times) values
  ('claude-sonnet-5-5',         2.00,   0.10,   2.50,  10.00, null,   1),
  ('claude-haiku-5-5',          0.10,   0.01,   0.125,  0.50, 100000, 5),
  ('eleven_flash_v2_5',         40.00,  40.00,  40.00,  0,    null,   1),  -- $0.04 per 1,000 characters
  ('whisper-large-v3-turbo',    0.011112, 0.011112, 0.011112, 0, null, 1),  -- $0.04 per hour of audio
  ('gpt-4o-mini-transcribe',    0.05,   0.05,   0.05,   0,    null,   1),  -- $0.003 per minute of audio
  -- An ESTIMATE, set high on purpose: Napkin bills in credits, not per call. Correct it from the Napkin invoice.
  ('napkin',                    100000, 100000, 100000, 0,    null,   1),  -- $0.10 per drawing
  ('*',                         4.00,   4.00,   5.00,  20.00, null,   1)   -- a model not listed: priced high, shown in the report
on conflict (model) do nothing;

-- 2. The caps. Change a number here and both servers use it on the next request; no deploy.
--    cap_usd: above it, lighter models. stop_usd: above it, AI that costs money waits for the reset (never crisis).
create table if not exists public.ai_budgets (
  tier text primary key, price_usd numeric not null, cap_usd numeric not null, stop_usd numeric not null,
  check (cap_usd >= 0 and stop_usd >= cap_usd)
);
insert into public.ai_budgets (tier, price_usd, cap_usd, stop_usd) values
  ('free',   0,    0.50, 1.00),
  ('trial',  0,    1.00, 2.00),
  ('pro',    4.99, 2.50, 4.25),
  ('weapon', 9.99, 5.00, 9.00)
on conflict (tier) do nothing;

-- 3. The cost on each usage_events row, and one running total per student and month (millionths of a dollar).
alter table public.usage_events add column if not exists cache_write_tokens integer not null default 0;
alter table public.usage_events add column if not exists cost_microusd bigint;

create table if not exists public.ai_spend_months (
  user_id uuid not null references auth.users (id) on delete cascade,
  month text not null, microusd bigint not null default 0,
  primary key (user_id, month)
);
-- What is running right now, so parallel requests can't all start under the same last cent.
create table if not exists public.ai_spend_holds (
  key text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  microusd bigint not null, created_at timestamptz not null default now()
);
create index if not exists ai_spend_holds_user_idx on public.ai_spend_holds (user_id);

create or replace function public.usage_event_cost() returns trigger
language plpgsql set search_path = public as $$
declare p public.ai_prices; plain bigint; times numeric;
begin
  -- Rows that are counts, not AI calls (crisis events and screen errors, rate tries, old audio rows): free, untouched.
  if new.model in ('none', 'rate') or new.feature = 'lecture_audio_ms' or new.feature like 'ai_rate:%' then
    new.cost_microusd := 0;
    return new;
  end if;
  begin
    select * into p from public.ai_prices where model = new.model;
    if not found then select * into p from public.ai_prices where model = '*'; end if;
    plain := greatest(0, new.prompt_tokens - new.cached_tokens - new.cache_write_tokens);
    times := case when p.long_over is not null and new.prompt_tokens > p.long_over then p.long_times else 1 end;
    new.cost_microusd := ceil(times * (plain * p.input + new.cached_tokens * p.cached
                              + new.cache_write_tokens * p.cache_write + new.completion_tokens * p.output));
    -- The crisis check, and the crisis reply read aloud, are Cordia's cost, never the student's.
    if new.user_id is not null and new.feature not in ('tutor_crisis_check', 'tutor_crisis_voice') then
      insert into public.ai_spend_months as m (user_id, month, microusd)
      values (new.user_id, to_char(coalesce(new.created_at, now()) at time zone 'UTC', 'YYYY-MM'), new.cost_microusd)
      on conflict (user_id, month) do update set microusd = m.microusd + excluded.microusd;
    end if;
  exception when others then
    raise warning 'usage_event_cost: %', sqlerrm;  -- a pricing mistake must never lose the row itself
    new.cost_microusd := null;
  end;
  return new;
end $$;
drop trigger if exists usage_event_cost on public.usage_events;
create trigger usage_event_cost before insert on public.usage_events for each row execute function public.usage_event_cost();

-- This month's earlier rows get their cost too, so the first report is complete. The students' running totals start
-- at zero from here: nobody begins this month already over a cap.
update public.usage_events e
   set cost_microusd = case when e.model in ('none', 'rate') or e.feature = 'lecture_audio_ms' or e.feature like 'ai_rate:%' then 0
     else ceil((case when p.long_over is not null and e.prompt_tokens > p.long_over then p.long_times else 1 end)
          * (greatest(0, e.prompt_tokens - e.cached_tokens) * p.input + e.cached_tokens * p.cached + e.completion_tokens * p.output)) end
  from public.ai_prices p
 where e.cost_microusd is null and e.created_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'
   and p.model = coalesce((select model from public.ai_prices where model = e.model), '*');

-- 4. ai_budget_start: before an AI request, under one lock per student. Answers which way to run it and holds its
--    estimated cost until ai_budget_finish. p_full / p_saver: the estimate with the normal and the lighter models.
create or replace function public.ai_budget_start(
  p_user_id uuid, p_tier text, p_key text, p_full bigint, p_saver bigint
) returns jsonb language plpgsql set search_path = public as $$
declare b public.ai_budgets; used bigint; mode text;
begin
  select * into b from public.ai_budgets where tier = p_tier;
  if not found then raise exception 'unknown tier %', p_tier; end if;
  perform pg_advisory_xact_lock(hashtextextended('ai_budget:' || p_user_id::text, 0));
  delete from public.ai_spend_holds where user_id = p_user_id and (created_at < now() - interval '20 minutes' or key = p_key);
  select coalesce((select microusd from public.ai_spend_months
                    where user_id = p_user_id and month = to_char(now() at time zone 'UTC', 'YYYY-MM')), 0)
       + coalesce((select sum(microusd) from public.ai_spend_holds where user_id = p_user_id), 0) into used;
  mode := case when used + greatest(0, p_full) <= b.cap_usd * 1000000 then 'full'
               when used + greatest(0, p_saver) <= b.stop_usd * 1000000 then 'saver'
               else 'stop' end;
  if mode <> 'stop' then
    insert into public.ai_spend_holds (key, user_id, microusd)
    values (p_key, p_user_id, greatest(0, case mode when 'full' then p_full else p_saver end));
  end if;
  return jsonb_build_object('mode', mode, 'used_microusd', used, 'cap_usd', b.cap_usd);
end $$;

-- The same answer without starting anything (Settings, the notice, calls no plan limit counts).
create or replace function public.ai_budget_status(p_user_id uuid, p_tier text) returns text
language sql stable set search_path = public as $$
  select case when m.used >= b.stop_usd * 1000000 then 'stop' when m.used >= b.cap_usd * 1000000 then 'saver' else 'full' end
    from public.ai_budgets b,
         (select coalesce((select microusd from public.ai_spend_months
                            where user_id = p_user_id and month = to_char(now() at time zone 'UTC', 'YYYY-MM')), 0) as used) m
   where b.tier = p_tier
$$;

create or replace function public.ai_budget_finish(p_key text) returns void
language sql set search_path = public as $$ delete from public.ai_spend_holds where key = p_key $$;

-- 5. The daily report: one row per student who used AI or pays, kept 400 days. No names or emails.
create table if not exists public.ai_spend_daily (
  day date not null,
  user_id uuid references auth.users (id) on delete cascade,
  tier text not null, price_usd numeric not null,
  day_usd numeric not null, month_usd numeric not null, assistant_month_usd numeric not null default 0,
  unpriced_calls integer not null default 0
);
create unique index if not exists ai_spend_daily_idx on public.ai_spend_daily (day, user_id) nulls not distinct;

create or replace function public.write_ai_spend_daily(p_day date default ((now() at time zone 'UTC')::date - 1))
returns void language plpgsql set search_path = public as $$
declare m date := date_trunc('month', p_day)::date;
begin
  create temp table if not exists _assistant (user_id uuid, usd numeric) on commit drop;
  truncate _assistant;
  if to_regclass('assistant.usage_ledger') is not null then
    execute 'insert into _assistant select user_id, sum(llm_cost_usd) from assistant.usage_ledger l where day between $1 and $2
             and exists (select 1 from auth.users u where u.id = l.user_id) group by 1'
      using m, p_day;
  end if;
  delete from public.ai_spend_daily where day = p_day or day < p_day - 400;
  insert into public.ai_spend_daily
  with events as (  -- a deleted account's leftover rows count as "no student"
    select case when exists (select 1 from auth.users u where u.id = e.user_id) then e.user_id end as user_id,
           e.created_at, e.cost_microusd, e.model
      from public.usage_events e
     where e.created_at >= m::timestamp at time zone 'UTC' and e.created_at < (p_day + 1)::timestamp at time zone 'UTC'
  ), spend as (
    select user_id,
           coalesce(sum(cost_microusd) filter (where created_at >= p_day::timestamp at time zone 'UTC'), 0) / 1e6 as day_usd,
           coalesce(sum(cost_microusd), 0) / 1e6 as month_usd,
           count(*) filter (where cost_microusd is null or (cost_microusd > 0 and model not in (select model from public.ai_prices))) as odd
      from events group by user_id
  ), plans as (  -- the same rules as entitlements.tier_for; only a paying Stripe subscription has a price
    select user_id,
           case when status not in ('active', 'trialing', 'past_due') then 'free'
                when status = 'trialing' then case when coalesce(pro_trial_ends_at, 'infinity') > now() then 'trial' else 'free' end
                when source = 'manual' and stripe_subscription_id is null
                  then case when coalesce(current_period_end, 'infinity') > now() and plan <> 'free' then 'comped' else 'free' end
                when plan = 'classroom_pro' then 'pro'
                when plan in ('academic_weapon', 'pro', 'classroom_plus') then 'weapon'
                else 'free' end as tier
      from public.user_subscriptions u where exists (select 1 from auth.users a where a.id = u.user_id)
  ), everyone as (
    select user_id from spend union select user_id from plans where tier in ('pro', 'weapon') union select user_id from _assistant
  )
  select p_day, e.user_id, case when e.user_id is null then 'no student' else coalesce(p.tier, 'free') end,
         coalesce((select price_usd from public.ai_budgets b where b.tier = p.tier), 0),
         coalesce(s.day_usd, 0), coalesce(s.month_usd, 0), coalesce(a.usd, 0), coalesce(s.odd, 0)
    from everyone e
    left join spend s on s.user_id is not distinct from e.user_id
    left join plans p on p.user_id = e.user_id
    left join _assistant a on a.user_id = e.user_id;
end $$;

-- 6. Only the servers touch any of this.
do $$ declare t text; begin
  foreach t in array array['ai_prices', 'ai_budgets', 'ai_spend_months', 'ai_spend_holds', 'ai_spend_daily'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
  end loop;
end $$;
revoke execute on function public.usage_event_cost() from public, anon, authenticated;
revoke execute on function public.ai_budget_start(uuid, text, text, bigint, bigint) from public, anon, authenticated;
revoke execute on function public.ai_budget_status(uuid, text) from public, anon, authenticated;
revoke execute on function public.ai_budget_finish(text) from public, anon, authenticated;
revoke execute on function public.write_ai_spend_daily(date) from public, anon, authenticated, service_role;
grant execute on function public.ai_budget_start(uuid, text, text, bigint, bigint) to service_role;
grant execute on function public.ai_budget_status(uuid, text) to service_role;
grant execute on function public.ai_budget_finish(text) to service_role;

do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('ai-spend-daily', '20 6 * * *', 'select public.write_ai_spend_daily()');
  end if;
end $$;
notify pgrst, 'reload schema';

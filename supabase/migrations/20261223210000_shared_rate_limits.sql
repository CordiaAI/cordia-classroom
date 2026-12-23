-- Shared rate limits: one count per student (or address) for every server, instead of one per machine.
-- Additive: a new table and two functions. Safe to run before the code ships: the backend uses it only when
-- SHARED_RATE_LIMITS=1 is set, and falls back to its in-process counts if the call fails.
--
-- The crisis paths never use it: the backend keeps the crisis screen's allowances in-process (rate_limit.LOCAL_ONLY),
-- and those allowances only ever decide whether an event is logged, never whether the student gets the reply.
--
-- Check afterwards:
--   select to_regclass('public.rate_counters');                                                  -- set
--   select has_function_privilege('authenticated', 'public.rate_take(text, integer, integer, integer)', 'EXECUTE');  -- false
--   select public.rate_take('check:me', 60, 2), public.rate_take('check:me', 60, 2), public.rate_take('check:me', 60, 2);
--                                                                                                -- true, true, false
--   delete from public.rate_counters where key = 'check:me';

-- Unlogged: counts are lost if the database restarts, which only resets everyone's current window. In exchange each
-- count skips the write-ahead log, so it stays cheap at many requests a second.
create unlogged table if not exists public.rate_counters (
  key text not null check (char_length(key) between 1 and 200),
  window_start timestamptz not null,
  hits integer not null check (hits >= 0),
  expires_at timestamptz not null,
  primary key (key, window_start)
);
create index if not exists rate_counters_expires_idx on public.rate_counters (expires_at);
alter table public.rate_counters enable row level security;
revoke all on table public.rate_counters from public, anon, authenticated;

-- Counts p_cost against p_key in the current FIXED window (it restarts on the window's edge, so across an edge a key can
-- briefly get up to twice p_limit) of p_window_seconds. True while the total stays within
-- p_limit; false, with nothing counted, when it would go over. One statement, so two servers counting at once
-- can never both get the last slot.
create or replace function public.rate_take(p_key text, p_window_seconds integer, p_limit integer, p_cost integer default 1)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  started timestamptz;
  used integer;
begin
  if p_key is null or char_length(p_key) not between 1 and 200
     or p_window_seconds not between 1 and 86400 or p_limit < 1 or p_cost not between 1 and 1000 then
    raise exception 'bad rate_take arguments' using errcode = '22023';
  end if;
  if p_cost > p_limit then
    return false;
  end if;
  started := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.rate_counters as c (key, window_start, hits, expires_at)
  values (p_key, started, p_cost, started + make_interval(secs => p_window_seconds))
  on conflict (key, window_start) do update set hits = c.hits + p_cost
    where c.hits + p_cost <= p_limit
  returning hits into used;
  return used is not null;
end
$$;
revoke execute on function public.rate_take(text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.rate_take(text, integer, integer, integer) to service_role;

-- Ended windows are never read again: cleared every five minutes.
create or replace function public.cleanup_rate_counters()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.rate_counters where expires_at < now();
$$;
revoke execute on function public.cleanup_rate_counters() from public, anon, authenticated;

do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('rate-counters-cleanup', '*/5 * * * *', 'select public.cleanup_rate_counters()');
  end if;
end $$;
notify pgrst, 'reload schema';

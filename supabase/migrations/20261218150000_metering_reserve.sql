-- Atomic usage reservation, so parallel requests can't overshoot a plan's monthly limit, and
-- recording minutes that are measured on the server.
-- Additive: every function is create-or-replace. NOT applied automatically: run it in the SQL editor
-- (the backend and the web app fall back to the older check-then-charge path until it exists). Apply it BEFORE
-- deploying the web app and the backend that call these functions.

-- 1. reserve_feature_usage: under a per-user-and-feature lock, count this month's ledger rows and, if
--    there is room, insert the row. True = reserved (or already counted under this key), false = at the limit.
create or replace function public.reserve_feature_usage(
  p_user_id uuid, p_feature text, p_month text, p_request_key text, p_limit integer
) returns boolean
language plpgsql
set search_path = public
as $$
declare
  used integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('usage:' || p_user_id::text || ':' || p_feature, 0));
  if p_request_key is not null and exists (
    select 1 from public.usage_ledger where user_id = p_user_id and request_key = p_request_key
  ) then
    return true;
  end if;
  select count(*) into used from public.usage_ledger
   where user_id = p_user_id and month = p_month and feature = p_feature;
  if used >= p_limit then
    return false;
  end if;
  insert into public.usage_ledger (user_id, feature, month, request_key)
  values (p_user_id, p_feature, p_month, p_request_key)
  on conflict (user_id, request_key) where request_key is not null do nothing;
  return true;
end;
$$;

-- 2. release_feature_usage: give a reservation back when the AI call failed.
create or replace function public.release_feature_usage(p_user_id uuid, p_request_key text)
returns void
language sql
set search_path = public
as $$
  delete from public.usage_ledger where user_id = p_user_id and request_key = p_request_key;
$$;

-- 3. charge_lecture_audio: recording minutes from audio the server measured. One small row per recording keeps
--    the milliseconds received so far and the whole minutes already charged; every part adds its milliseconds and
--    the recording is charged up to ceil(total / 1 minute) ledger rows under keys lecture_minute:<recording>:<n>.
--    Twenty-second parts therefore add up to whole minutes, a repeated part counts again (never free), and a
--    client that forges its own timings changes nothing. Cost per call: one primary-key row, no sums or scans.
--    Returns the minutes this recording has been charged.
create table if not exists public.lecture_audio_charges (
  user_id uuid not null,
  recording text not null,
  total_ms bigint not null default 0,
  minutes_charged integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, recording)
);
create index if not exists lecture_audio_charges_updated_idx on public.lecture_audio_charges (updated_at);
alter table public.lecture_audio_charges enable row level security;
revoke all on table public.lecture_audio_charges from public, anon, authenticated;
grant all on table public.lecture_audio_charges to service_role;

create or replace function public.charge_lecture_audio(
  p_user_id uuid, p_recording text, p_seq integer, p_ms bigint, p_month text
) returns integer
language plpgsql
set search_path = public
as $$
declare
  total bigint;
  done integer;
  minutes integer;
  n integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('lecture:' || p_user_id::text || ':' || p_recording, 0));
  insert into public.lecture_audio_charges (user_id, recording, total_ms)
  values (p_user_id, p_recording, least(greatest(0, p_ms), 2000000000))
  on conflict (user_id, recording) do update
    set total_ms = least(public.lecture_audio_charges.total_ms + least(greatest(0, p_ms), 2000000000), 40000000000),
        updated_at = now()
  returning total_ms, minutes_charged into total, done;
  minutes := ceil(total / 60000.0)::integer;
  for n in done .. minutes - 1 loop
    insert into public.usage_ledger (user_id, feature, month, request_key)
    values (p_user_id, 'lecture_minute', p_month, left('lecture_minute:' || p_recording || ':' || n::text, 120))
    on conflict (user_id, request_key) where request_key is not null do nothing;
  end loop;
  if minutes > done then
    update public.lecture_audio_charges set minutes_charged = minutes where user_id = p_user_id and recording = p_recording;
  end if;
  return greatest(minutes, done);
end;
$$;

-- 4. take_ai_rate: the per-student rate limit of the web app's AI routes in ONE call: under a lock, count the
--    rows of each window and insert this try only when every window has room. A refused try leaves no row.
--    p_windows_s and p_maxes are matching arrays (window length in seconds, tries allowed in it).
create table if not exists public.ai_rate_events (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  route text not null,
  created_at timestamptz not null default now()
);
create index if not exists ai_rate_events_user_route_idx on public.ai_rate_events (user_id, route, created_at desc);
create index if not exists ai_rate_events_created_idx on public.ai_rate_events (created_at);
alter table public.ai_rate_events enable row level security;
revoke all on table public.ai_rate_events from public, anon, authenticated;
grant all on table public.ai_rate_events to service_role;

create or replace function public.take_ai_rate(p_user_id uuid, p_route text, p_windows_s integer[], p_maxes integer[])
returns boolean
language plpgsql
set search_path = public
as $$
declare
  i integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('rate:' || p_user_id::text || ':' || p_route, 0));
  for i in 1 .. coalesce(array_length(p_windows_s, 1), 0) loop
    if (select count(*) from public.ai_rate_events
         where user_id = p_user_id and route = p_route
           and created_at > now() - make_interval(secs => p_windows_s[i])) >= p_maxes[i] then
      return false;
    end if;
  end loop;
  insert into public.ai_rate_events (user_id, route) values (p_user_id, p_route);
  return true;
end;
$$;

-- 5. Retention: rate rows only matter for an hour or two and a recording's running total for a day. Scheduled
--    with pg_cron when the project has it (as the other cleanups do); the older fallback rows kept in usage_events
--    (ai_rate:* and lecture_audio_ms) are cleaned the same way.
create or replace function public.cleanup_metering_rows()
returns void
language plpgsql
set search_path = public
as $$
begin
  delete from public.ai_rate_events where created_at < now() - interval '2 hours';
  delete from public.lecture_audio_charges where updated_at < now() - interval '2 days';
  -- the routes of the web's rate check before take_ai_rate exists (lib/server/aiMeter.mjs legacyRateCheck); a fixed
  -- list lets the (feature, created_at) index serve the delete, which a LIKE pattern does not
  delete from public.usage_events
   where feature = any (array[
           'ai_rate:cover_icons', 'ai_rate:guide_notes', 'ai_rate:lecture_chunk', 'ai_rate:lecture_notes',
           'ai_rate:lecture_title', 'ai_rate:lecture_save', 'ai_rate:lecture_analyze', 'ai_rate:lecture_merge'
         ])
     and created_at < now() - interval '2 hours';
  delete from public.usage_events
   where feature = 'lecture_audio_ms' and created_at < now() - interval '2 days';
end;
$$;
revoke execute on function public.cleanup_metering_rows() from public, anon, authenticated;

do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.schedule('metering-rows-cleanup', '17 * * * *', 'select public.cleanup_metering_rows()');
  end if;
end $$;

revoke execute on function public.reserve_feature_usage(uuid, text, text, text, integer) from public, anon, authenticated;
revoke execute on function public.release_feature_usage(uuid, text) from public, anon, authenticated;
revoke execute on function public.charge_lecture_audio(uuid, text, integer, bigint, text) from public, anon, authenticated;
revoke execute on function public.take_ai_rate(uuid, text, integer[], integer[]) from public, anon, authenticated;

notify pgrst, 'reload schema';

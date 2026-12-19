-- Atomic usage reservation, so parallel requests can't overshoot a plan's monthly limit, and
-- recording minutes that are measured on the server.
-- Additive: every function is create-or-replace. NOT applied automatically: run it in the SQL editor
-- (the backend and the web app fall back to the older check-then-charge path until it exists).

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

-- 3. charge_lecture_audio: recording minutes from audio the server measured. Each chunk's milliseconds are
--    kept in usage_events (one row per chunk received, a repeated chunk counts again); the recording is then
--    charged ceil(total / 1 minute) ledger rows under keys lecture_minute:<recording>:<n>, so 20-second chunks
--    add up to whole minutes and a client that forges its own timings changes nothing. Returns the minutes
--    this recording has been charged.
create or replace function public.charge_lecture_audio(
  p_user_id uuid, p_recording text, p_seq integer, p_ms bigint, p_month text
) returns integer
language plpgsql
set search_path = public
as $$
declare
  total_ms bigint;
  minutes integer;
  n integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('lecture:' || p_user_id::text || ':' || p_recording, 0));
  insert into public.usage_events (user_id, feature, model, prompt_tokens, completion_tokens, cached_tokens)
  values (p_user_id, 'lecture_audio_ms', p_recording || ':' || p_seq::text, least(greatest(0, p_ms), 2000000000), 0, 0);
  select coalesce(sum(prompt_tokens), 0) into total_ms from public.usage_events
   where user_id = p_user_id and feature = 'lecture_audio_ms'
     and left(model, length(p_recording) + 1) = p_recording || ':';
  minutes := ceil(total_ms / 60000.0)::integer;
  for n in 0 .. minutes - 1 loop
    insert into public.usage_ledger (user_id, feature, month, request_key)
    values (p_user_id, 'lecture_minute', p_month, left('lecture_minute:' || p_recording || ':' || n::text, 120))
    on conflict (user_id, request_key) where request_key is not null do nothing;
  end loop;
  return minutes;
end;
$$;

revoke execute on function public.reserve_feature_usage(uuid, text, text, text, integer) from public, anon, authenticated;
revoke execute on function public.release_feature_usage(uuid, text) from public, anon, authenticated;
revoke execute on function public.charge_lecture_audio(uuid, text, integer, bigint, text) from public, anon, authenticated;

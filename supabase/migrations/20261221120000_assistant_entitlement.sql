-- Cordia Assistant as its own app (assistant.cordiaai.io). NOT APPLIED: Jude runs this in the SQL editor after review.
--
-- Who has the Assistant, decided in ONE place that Classroom and the Assistant both read:
--   public.has_cordia_assistant(user_id) is true when
--     (a) Classroom's plan is Academic Weapon (user_subscriptions, read exactly like
--         backend/services/entitlements.py tier_for: academic_weapon, or the old single plan pro/classroom_plus;
--         active, trialing or past_due; a no-card trial ends at pro_trial_ends_at; a manual grant ends at
--         current_period_end), or
--     (b) the student pays for the Assistant on its own: an active or trialing row in assistant_subscriptions,
--         which only the Assistant's Stripe webhook writes (service role). A trial ends at trial_ends_at even if
--         Stripe's webhook is late.
-- Classroom Pro ($4.99) does not include the Assistant (Jude, 2026-12-21).
--
-- Additive only: nothing existing is changed or dropped. Safe to run before or after the web and backend deploys:
-- the backend falls back to "Academic Weapon only" until this function exists.
-- Tested by tests/test_assistant_entitlement.py SqlCaseTests (a throwaway local Postgres with tests/rls/supabase_stub.sql).

create table if not exists public.assistant_subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  -- Stripe's subscription status, as the Assistant's webhook last saw it.
  status text not null check (status in ('incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused')),
  stripe_customer_id text,
  stripe_subscription_id text unique,
  price_id text,
  current_period_end timestamptz,
  trial_ends_at timestamptz,
  cancel_at_period_end boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- A student may read their own row (to show their Assistant plan); nobody writes with a student sign-in.
alter table public.assistant_subscriptions enable row level security;
drop policy if exists "assistant_subscriptions: own row" on public.assistant_subscriptions;
create policy "assistant_subscriptions: own row" on public.assistant_subscriptions
  for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.assistant_subscriptions from anon, authenticated;
grant select on public.assistant_subscriptions to authenticated;
grant all on public.assistant_subscriptions to service_role;

create or replace function public.has_cordia_assistant(p_user_id uuid default auth.uid())
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  caller_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  );
begin
  if p_user_id is null then
    return false;
  end if;
  -- A signed-in student can only ask about themselves; the servers (service role) can ask about anyone.
  if caller_role is distinct from 'service_role' and p_user_id is distinct from auth.uid() then
    return false;
  end if;

  return exists (
    select 1 from public.user_subscriptions s
    where s.user_id = p_user_id
      and s.plan in ('academic_weapon', 'pro', 'classroom_plus')
      and s.status in ('active', 'trialing', 'past_due')
      and not (s.status = 'trialing' and s.pro_trial_started_at is not null
               and s.pro_trial_ends_at is not null and s.pro_trial_ends_at <= now())
      and not (s.source = 'manual' and nullif(s.stripe_subscription_id, '') is null
               and s.current_period_end is not null and s.current_period_end <= now())
  ) or exists (
    select 1 from public.assistant_subscriptions a
    where a.user_id = p_user_id
      and (a.status = 'active'
           or (a.status = 'trialing' and (a.trial_ends_at is null or a.trial_ends_at > now())))
  );
end;
$$;

revoke all on function public.has_cordia_assistant(uuid) from public, anon;
grant execute on function public.has_cordia_assistant(uuid) to authenticated, service_role;

-- SEC1 part 2: is_classroom_member only answers about the person asking (run by the owner in the SQL editor).
--
-- Before: any signed-in account could call /rest/v1/rpc/is_classroom_member with any classroom id
-- and ANY user id, and learn whether that person is an active member (it runs as SECURITY DEFINER,
-- so it sees every membership). Guessing both ids is hard, but it should not answer at all.
-- After: it answers true only when u is the caller. The four read rules that use it already pass
-- auth.uid() as u, so what members see is unchanged. Nothing in the backend or web calls it
-- (the backend checks membership itself with the service role).
--
-- The other functions the security advisor lists are meant to be called by signed-in students and
-- stay as they are: is_admin() (only says whether YOU are an admin), is_class_member(class) (only
-- about you), merge_study_progress and set_my_timezone (write only your own rows, refuse anon).
--
-- Undo: re-run the function from supabase/migrations/20261114120000_classrooms.sql.

create or replace function public.is_classroom_member(c uuid, u uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(u = (select auth.uid()), false) and exists (
    select 1 from public.classroom_members m join public.classrooms r on r.id = m.classroom_id
    where m.classroom_id = c and m.user_id = u and m.status = 'active' and r.archived_at is null
  )
$$;
revoke execute on function public.is_classroom_member(uuid, uuid) from public, anon;
grant execute on function public.is_classroom_member(uuid, uuid) to authenticated, service_role;

-- Check: signed in as a member, select public.is_classroom_member('<room>', auth.uid()) is true;
-- with someone else's id it is false.

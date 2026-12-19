-- Instructor opt-out requests. NOT APPLIED: Jude runs this in the SQL editor after review.
--
-- POST /instructors/block now only records a request here; the owner approves each one by hand
-- (POST /admin/instructor-requests/{id}), and only then does the course opt out and the person get an
-- instructor_blocks row (which is what makes someone a verified instructor). Idempotent; server (service role) only.

create table if not exists public.instructor_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  email text not null,
  school_id uuid not null references public.schools(id) on delete cascade,
  course_code text not null,
  course_code_normalized text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  unique (user_id, school_id, course_code_normalized)
);

create index if not exists instructor_requests_pending_idx on public.instructor_requests (created_at) where status = 'pending';

alter table public.instructor_requests enable row level security;
revoke all on table public.instructor_requests from public, anon, authenticated;
grant select, insert, update, delete on table public.instructor_requests to service_role;

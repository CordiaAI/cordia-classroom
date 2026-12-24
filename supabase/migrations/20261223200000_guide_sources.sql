-- NOT APPLIED: Jude runs this in the SQL editor after review, as one script. It applies completely or not at all.
-- Source view: the text of each page or slide a guide was made from, so the outline can show it beside the guide.
--
-- One row per guide, new uploads only (no backfill: older files were never kept). The original file is NOT kept,
-- only its text: pages is [{"n": 1, "text": "..."}, ...], one entry per page or slide that has any.
--   Deleted with the guide and with the account (both foreign keys cascade).
--   Never shared: it is its own table so that sharing, copying or listing a guide cannot pick it up.
--   Included in Download my data.
-- Only the backend (service role) reads or writes it, and every read checks the owner, like study_guides: row-level
-- security is on with no client policy, and the client roles have no grant.
--
-- Safe to run before the backend is deployed: nothing uses the table until then. To undo: drop table public.guide_sources;

begin;

set local lock_timeout = '5s';

create table if not exists public.guide_sources (
  guide_id uuid primary key references public.study_guides (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null,
  file_name text not null default '',
  pages jsonb not null,
  created_at timestamptz not null default now(),
  constraint guide_sources_kind_check check (kind in ('page', 'slide')),
  constraint guide_sources_file_name_check check (char_length(file_name) <= 300),
  -- A PDF is at most 600 pages and a file at most 500,000 characters (services/file_extraction.py).
  constraint guide_sources_pages_check check (
    case when jsonb_typeof(pages) = 'array' then jsonb_array_length(pages) between 1 and 600 else false end),
  constraint guide_sources_size_check check (octet_length(pages::text) <= 2500000)
);

-- Download my data and account deletion look rows up by student.
create index if not exists guide_sources_user_idx on public.guide_sources (user_id);

alter table public.guide_sources enable row level security;
revoke all on table public.guide_sources from public, anon, authenticated;
grant select, insert, update, delete on table public.guide_sources to service_role;

commit;

-- NOT APPLIED: waiting for owner's OK (Jude reviews this text before it touches production).
-- Run after 20261130120000_saved_chats.sql (already live: it added tutor_chats.class_id).
-- S1: a chat's SCOPE is kept apart from its FILING.
--   tutor_chats.class_id     (existing) FILING: the class the chat is listed under (a class's Chats tab). Set once, when
--                            the chat is made (the class of its first message; none if that message had no class), or
--                            by Move to class. Nothing else writes it, the composer's picker included.
--   tutor_chats.guide_id     (existing) the guide the chat was last about; the picker's guide when the chat reopens.
--   tutor_chats.scope_class_id  (new) the class the picker showed on the chat's last message; null with no guide = "All
--                            classes". Deleting the class sets it back to null (on delete set null), as for class_id.
--   tutor_chats.scope_set    (new) true once a message was sent with a scope the student chose. It is what tells "All
--                            classes" (scope_set, no guide, no class) from a chat that never had a scope (false: the chat
--                            reopens on its guide, else its filing class, as it did before this).
-- Additive only: two nullable-or-defaulted columns and one partial index. No backfill (nothing is rewritten, no chat is
-- re-filed), no policy or grant change (row-level security stays on, client roles keep no access; only the backend
-- reads or writes tutor_chats, and its service_role grant already covers new columns).
--
-- The backend works with or without this file: before it runs, a chat's guide is kept as before and a class-only or "All
-- classes" scope reopens on the chat's filing class; after it runs, the scope is restored exactly.
--
-- How to apply: this file carries its own begin; ... commit; and is applied as ONE script (paste it into the SQL editor
-- and run it once, or psql -f). It gives up after 5 seconds instead of queueing behind a lock (set local lock_timeout):
-- if that happens nothing changed, run it again at a quieter moment. Running it again changes nothing.

begin;

set local lock_timeout = '5s';

alter table public.tutor_chats
  add column if not exists scope_set boolean not null default false,
  add column if not exists scope_class_id uuid references public.folders(id) on delete set null;

-- Deleting a class sets scope_class_id to null on the chats that carry it; without an index that starts with
-- scope_class_id, every class delete would scan the whole table (the same reason class_id has one).
create index if not exists tutor_chats_scope_class_id
  on public.tutor_chats (scope_class_id) where scope_class_id is not null;

commit;

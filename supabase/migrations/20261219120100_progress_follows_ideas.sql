-- NOT APPLIED: waiting for owner's OK. Cards and Learn levels that follow their idea (ids), not their position.
--
-- apply_study_progress (behind merge_study_progress and mcp_record_answer) saves flashcard schedule
-- entries and Learn levels keyed by position. This redefines it (copied from
-- 20261111130000_learn_test_format.sql, so it keeps test_format) with two additions, nothing removed:
--   1. A card entry may carry the card's idea id ("id"). When it does, the card is found by that id in
--      the guide's flashcards and the entry is written at ITS CURRENT position, even if the screen that
--      sent it loaded the cards in an older order (a card inserted or moved meanwhile). The id is stored
--      on the schedule entry, so readers (web/lib/spacedReview.mjs alignProgress) can follow an entry
--      to its card. An id that no card has (the card was removed or regenerated) is skipped, not an
--      error: the rest of the save still goes through. When several cards share an id, the sent
--      position is kept if that card has the id, otherwise the entry is skipped (never written to the
--      wrong twin). An entry with no id is written by position as before.
--   2. A Learn level may carry the question's idea id ("id", 6-32 lower-case letters and digits); it is
--      stored so the knowledge map matches a card to its Learn level by idea before the 48-character
--      question fingerprint (backend/routers/guides.py flashcard_learn_levels).
-- Stored data keeps its shape (index keys), so nothing needs converting: entries without ids are read by
-- position as before, and get their id the next time the card is answered (the app also sends ids for
-- scheduled cards that lack one, a few at a time).
--
-- Until this runs the app still works: the id fields are ignored by the older function, and the Python
-- fallback routes (PATCH /guides/{id}/flashcard-progress and /learn-progress) keep them.
--
-- Rollback: re-run the apply_study_progress definition from 20261111130000_learn_test_format.sql.

create or replace function public.apply_study_progress(owner uuid, guide uuid, cards jsonb default null, learn jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  row_found public.study_guides%rowtype;
  progress jsonb;
  schedule jsonb;
  known jsonb;
  unknown jsonb;
  levels jsonb;
  fmt jsonb;
  card_count integer;
  item record;
  idx integer;
  idea text;
  hits integer[];
  stale record;
  mover jsonb;
  mover_id text;
  mover_list text;
  cur integer;
  disp jsonb;
  disp_list text;
  moved integer;
  idx_steps integer := 0;
begin
  select * into row_found from public.study_guides g where g.id = guide and g.user_id = owner for update;
  if not found then
    raise exception 'No study set with that id' using errcode = 'P0002';
  end if;
  progress := case when jsonb_typeof(row_found.flashcard_progress) = 'object' then row_found.flashcard_progress else '{}'::jsonb end;

  if cards is not null and cards <> '{}'::jsonb then
    if jsonb_typeof(cards) <> 'object' then
      raise exception 'cards must be an object' using errcode = '22023';
    end if;
    card_count := case when jsonb_typeof(row_found.flashcards) = 'array' then jsonb_array_length(row_found.flashcards) else 0 end;
    if (select count(*) from jsonb_object_keys(cards)) > 2000 then
      raise exception 'Too many cards' using errcode = '22023';
    end if;
    schedule := case when jsonb_typeof(progress -> 'schedule') = 'object' then progress -> 'schedule' else '{}'::jsonb end;
    known := case when jsonb_typeof(progress -> 'known') = 'array' then progress -> 'known' else '[]'::jsonb end;
    unknown := case when jsonb_typeof(progress -> 'unknown') = 'array' then progress -> 'unknown' else '[]'::jsonb end;
    for item in select key, value from jsonb_each(cards) loop
      if item.key !~ '^[0-9]{1,4}$' or jsonb_typeof(item.value) <> 'object'
        or jsonb_typeof(item.value -> 'box') <> 'number' or jsonb_typeof(item.value -> 'known') <> 'boolean'
        or coalesce(item.value ->> 'due', '') !~ '^\d{4}-\d{2}-\d{2}$' then
        raise exception 'Invalid card entry' using errcode = '22023';
      end if;
      idx := item.key::integer;
      -- A card id wins over the position the screen sent: find where that card is now.
      idea := null;
      if jsonb_typeof(item.value -> 'id') = 'string' and (item.value ->> 'id') ~ '^[a-z0-9]{6,32}$' then
        idea := item.value ->> 'id';
        select array_agg((t.pos - 1)::integer order by t.pos) into hits
          from jsonb_array_elements(case when card_count > 0 then row_found.flashcards else '[]'::jsonb end)
            with ordinality as t(card, pos) where t.card ->> 'idea_id' = idea;
        if hits is null then
          continue; -- no card has this id any more
        elsif array_length(hits, 1) = 1 then
          idx := hits[1];
          -- The card moved: its entry at an older position goes, so it is not counted twice and the
          -- position is free for the card that now sits there.
          for stale in select e.key from jsonb_each(schedule) e where e.value ->> 'id' = idea and e.key <> idx::text loop
            schedule := schedule - stale.key;
            known := coalesce((select jsonb_agg(v) from jsonb_array_elements(known) v where v <> to_jsonb(stale.key::integer)), '[]'::jsonb);
            unknown := coalesce((select jsonb_agg(v) from jsonb_array_elements(unknown) v where v <> to_jsonb(stale.key::integer)), '[]'::jsonb);
          end loop;
        elsif not (idx = any(hits)) then
          continue; -- several cards share the id and the sent position is not one of them
        end if;
      end if;
      if idx >= card_count or (item.value ->> 'box') !~ '^[0-5]$' then
        raise exception 'Invalid card entry' using errcode = '22023';
      end if;
      perform (item.value ->> 'due')::date;
      -- Write the entry at idx. If another card's stamped entry is still stored there (cards were
      -- inserted or moved since it was saved), it is not erased: it moves to its own card's position,
      -- and whatever it displaces there moves on in turn (a few steps at most). It is dropped only when
      -- no card has its id (or that card already has an entry of its own).
      mover := jsonb_strip_nulls(jsonb_build_object('box', (item.value ->> 'box')::integer, 'due', item.value ->> 'due', 'id', idea));
      mover_id := idea;
      mover_list := case when (item.value ->> 'known')::boolean then 'known' else 'unknown' end;
      cur := idx;
      moved := 0;
      loop
        disp := schedule -> cur::text;
        disp_list := case when known @> to_jsonb(cur) then 'known' when unknown @> to_jsonb(cur) then 'unknown' end;
        schedule := schedule || jsonb_build_object(cur::text, mover);
        -- Same lists as lib/spacedReview.mjs applyResults: known cards out of unknown, missed ones out of known.
        known := coalesce((select jsonb_agg(v) from jsonb_array_elements(known) v where v <> to_jsonb(cur)), '[]'::jsonb);
        unknown := coalesce((select jsonb_agg(v) from jsonb_array_elements(unknown) v where v <> to_jsonb(cur)), '[]'::jsonb);
        if mover_list = 'known' then known := known || to_jsonb(cur);
        elsif mover_list = 'unknown' then unknown := unknown || to_jsonb(cur);
        end if;
        exit when disp is null or disp ->> 'id' is null or disp ->> 'id' is not distinct from mover_id;
        select array_agg((t.pos - 1)::integer order by t.pos) into hits
          from jsonb_array_elements(case when card_count > 0 then row_found.flashcards else '[]'::jsonb end)
            with ordinality as t(card, pos) where t.card ->> 'idea_id' = disp ->> 'id';
        exit when hits is null;
        exit when exists (select 1 from unnest(hits) h where schedule -> h::text ->> 'id' = disp ->> 'id');
        select h into moved from unnest(hits) h where h <> cur order by h limit 1;
        exit when moved is null;
        mover := disp;
        mover_id := disp ->> 'id';
        mover_list := disp_list;
        cur := moved;
        moved := 0;
        idx_steps := coalesce(idx_steps, 0) + 1;
        exit when idx_steps > 8;
      end loop;
      idx_steps := 0;
    end loop;
    progress := progress || jsonb_build_object('schedule', schedule, 'known', known, 'unknown', unknown,
      'last_studied', to_jsonb(to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
  end if;

  if learn is not null and learn <> '{}'::jsonb then
    if jsonb_typeof(learn) <> 'object' then
      raise exception 'learn must be an object' using errcode = '22023';
    end if;
    levels := case when jsonb_typeof(progress -> 'learn' -> 'levels') = 'object' then progress -> 'learn' -> 'levels' else '{}'::jsonb end;
    if learn ? 'levels' then
      if jsonb_typeof(learn -> 'levels') <> 'object' or (select count(*) from jsonb_object_keys(learn -> 'levels')) > 2000 then
        raise exception 'Invalid Learn levels' using errcode = '22023';
      end if;
      for item in select key, value from jsonb_each(learn -> 'levels') loop
        if item.key !~ '^[0-9]{1,4}$' or jsonb_typeof(item.value) <> 'object'
          or coalesce(item.value ->> 'l', '') !~ '^[0-3]$' or jsonb_typeof(item.value -> 'q') <> 'string'
          or length(item.value ->> 'q') > 64
          or (item.value ? 'id' and (jsonb_typeof(item.value -> 'id') <> 'string' or (item.value ->> 'id') !~ '^[a-z0-9]{6,32}$'))
          or (item.value ? 'at' and jsonb_typeof(item.value -> 'at') <> 'null' and coalesce(item.value ->> 'at', '') !~ '^\d{4}-\d{2}-\d{2}$') then
          raise exception 'Invalid Learn level' using errcode = '22023';
        end if;
        levels := levels || jsonb_build_object(item.key, jsonb_strip_nulls(jsonb_build_object(
          'l', (item.value ->> 'l')::integer, 'q', item.value ->> 'q', 'id', item.value ->> 'id',
          'sure', case when item.value -> 'sure' = 'true'::jsonb then true end)) || jsonb_build_object('at', item.value -> 'at'));
      end loop;
    end if;
    -- What the test is like (Learn, LEARN_LADDER_V2): taken when sent and valid, otherwise the saved one is kept.
    fmt := case
      when learn ? 'test_format' and learn ->> 'test_format' in ('mc', 'short', 'essay', 'mix', 'unsure') then learn -> 'test_format'
      when jsonb_typeof(progress -> 'learn' -> 'test_format') = 'string' then progress -> 'learn' -> 'test_format'
    end;
    progress := progress || jsonb_build_object('learn', jsonb_build_object(
      'levels', levels,
      'test_date', case
        when learn ? 'test_date' then
          case when jsonb_typeof(learn -> 'test_date') = 'string' and learn ->> 'test_date' ~ '^\d{4}-\d{2}-\d{2}$' then learn -> 'test_date' else 'null'::jsonb end
        else coalesce(progress -> 'learn' -> 'test_date', 'null'::jsonb)
      end) || case when fmt is null then '{}'::jsonb else jsonb_build_object('test_format', fmt) end);
  end if;

  update public.study_guides set flashcard_progress = progress where id = guide;
  return progress;
end
$$;
revoke execute on function public.apply_study_progress(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.apply_study_progress(uuid, uuid, jsonb, jsonb) to service_role;

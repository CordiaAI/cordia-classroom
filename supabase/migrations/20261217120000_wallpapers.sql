-- "Your own" background in Make it yours (W1). NOT APPLIED: Jude runs this in the SQL editor after review.
--
-- The browser shrinks the photo to at most 2560 px and re-encodes it as WebP (JPEG where it can't write WebP),
-- which drops its camera data. The web server (pages/api/wallpaper.js, service role) checks the student and the
-- bytes, stores it at <user id>/<random>.webp, removes the student's older ones and hands back a signed link that
-- lasts a week. The look (Supabase user metadata, progress.look) keeps only the path.
--
-- Private bucket: nothing is public, and no link works without a signature. The policies below let a signed-in
-- student reach only the files under their own folder (the server uses the service role and checks the same
-- thing itself); nobody can list or read another student's photos. Account deletion removes the folder
-- (backend/routers/auth.py _erase_account). Until this runs, Make it yours says "Your own background isn't set up
-- yet" and every other background works as before.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('wallpapers', 'wallpapers', false, 6291456, array['image/webp', 'image/jpeg'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "wallpapers: owner reads" on storage.objects;
create policy "wallpapers: owner reads" on storage.objects
  for select to authenticated
  using (bucket_id = 'wallpapers' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "wallpapers: owner adds" on storage.objects;
create policy "wallpapers: owner adds" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'wallpapers' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "wallpapers: owner replaces" on storage.objects;
create policy "wallpapers: owner replaces" on storage.objects
  for update to authenticated
  using (bucket_id = 'wallpapers' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'wallpapers' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "wallpapers: owner removes" on storage.objects;
create policy "wallpapers: owner removes" on storage.objects
  for delete to authenticated
  using (bucket_id = 'wallpapers' and (storage.foldername(name))[1] = (select auth.uid())::text);

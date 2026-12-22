-- Profile photo (Settings › Account). NOT APPLIED: Jude runs this in the SQL editor after review.
--
-- The browser crops the photo to a centred square, draws it at 512 px and re-encodes it as WebP, which drops its
-- camera data. The web server (pages/api/avatar.js, service role) checks the student, hands back a one-time signed
-- upload link for <user id>/<random>.webp, then checks the stored bytes, removes the student's older photos and
-- returns a signed read link that lasts a week. The account keeps only the path (progress `avatar`).
--
-- Private bucket: nothing is public, and no link works without a signature. Students never write to the bucket with
-- their own sign-in (uploads go through the server's signed link, as the wallpapers bucket does since
-- 20261218120000_wallpapers_server_writes_only.sql), so they get only these two rules: read and remove the files in
-- their own folder. Account deletion removes the folder (backend/routers/auth.py _erase_account). Until this runs,
-- Settings says "Profile photos aren't set up yet" on upload; Google photos and initials work as before.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', false, 2097152, array['image/webp', 'image/jpeg'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "avatars: owner reads" on storage.objects;
create policy "avatars: owner reads" on storage.objects
  for select to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "avatars: owner removes" on storage.objects;
create policy "avatars: owner removes" on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

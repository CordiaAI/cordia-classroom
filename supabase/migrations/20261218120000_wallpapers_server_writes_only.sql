-- "Your own" background (W1 gaps, PR 379). NOT APPLIED: Jude runs this in the SQL editor after review.
--
-- Photos now go straight from the browser to storage through a one-time signed upload link that the web server
-- (service role) makes for <user id>/<random>.webp; the server then checks the bytes and size and keeps one photo
-- per student. Students therefore never write to the bucket with their own sign-in, so the "owner adds" and
-- "owner replaces" policies from 20261217120000_wallpapers.sql only let someone skip those checks. This removes
-- them. Reading and removing their own photos stays as it was. Safe to run before or after the web deploy: the
-- signed upload link works without these policies, and nothing in the app used them.

drop policy if exists "wallpapers: owner adds" on storage.objects;
drop policy if exists "wallpapers: owner replaces" on storage.objects;

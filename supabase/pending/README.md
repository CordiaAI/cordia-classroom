# Database changes that wait for the owner

Nothing runs these files. The project's Supabase GitHub connection tries to apply new files in `supabase/migrations/` when `main` changes, so a script that must not run yet can't sit there.

The owner approves the exact SQL, then it is run in the Supabase SQL editor. After that, move the file to `supabase/migrations/` with a date in its name, as the record of what the database has.

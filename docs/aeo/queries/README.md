# Acquisition queries

Read-only SQL for the AI-referral funnel. Run these in the Supabase SQL editor, where `auth.users` can be read. Every query here is a single `SELECT` and changes nothing.

## When tracking went live

First-touch attribution went live at **2026-11-09 02:56:32 UTC**. That's when the live backend's `https://autostudy-ai.fly.dev/openapi.json` first listed `acquisition` under `AgeRequest`, after the redeploy from main.

Earlier the same day, the `user_profiles.acquisition` migration was applied and `ACQUISITION_TRACKING=1` was set. But the first backend deploy ran from code without the `acquisition` field on `POST /auth/age`, so sign-ups before 02:56:32 UTC were saved without first-touch data.

Until version 2 (fixed channels), only the first public page was noted, so sign-ups through a shared guide or an invite saved nothing. The first version also saved the landing path, the referring host and campaign text.

**`ai-funnel.sql` reads version 2 only.** Older sign-ups show as `not_recorded`. Version 2 starts with the backend deploy that first accepts it. The web app deploys a few minutes earlier, so sign-ups in between save no source.

## Files

- `ai-funnel.sql`: sign-ups in the last 7 and 30 days by channel and source. For each group it also counts who made a first guide, studied, started a trial, and is paying.

## Check: are new sign-ups getting a source?

Run this 48 hours after version 2 is live, with that time in `go_live`.

```sql
with go_live as (select timestamptz 'YYYY-MM-DD HH:MM:SS+00' as at),
new_users as (
  select u.id from auth.users u cross join go_live g
  where u.created_at >= g.at and u.id not in (select user_id from public.app_admins)
)
select count(*) as signups,
       count(p.birth_month) as finished_age_step,
       count(*) filter (where p.acquisition->>'v' = '2' and p.acquisition->>'signup_channel' <> 'direct_or_unknown') as known,
       count(*) filter (where p.acquisition->>'v' = '2' and p.acquisition->>'signup_channel' = 'direct_or_unknown') as direct_or_unknown,
       count(*) filter (where coalesce(p.acquisition->>'v', '') <> '2') as not_recorded
from new_users n left join public.user_profiles p on p.id = n.id;
```

How to read it:

- **Coverage is `known` divided by `signups`.** `direct_or_unknown` means the browser noted the visit but nothing said where it came from. It is not a source that was found.
- **`known` and `direct_or_unknown` both at 0 while `finished_age_step` is above 0:** check that `openapi.json` lists `acquisition`, that `ACQUISITION_TRACKING` is on in Fly, and `cd backend && fly logs` for "First-touch attribution not saved".
- **Don't expect 100%.** The note is sent only at the age step, and only from a browser that kept one: an app that opens links in its own browser, a private window or a second device loses it.
- **Never save an account id here.** Add test accounts to the exclusion in the SQL editor instead.

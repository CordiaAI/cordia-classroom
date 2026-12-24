# Region move: the servers go to the database (SCALE1)

The database (Supabase project, `us-west-2`, Oregon) and the API (Fly app `autostudy-ai`, `iad`, Virginia) are on
opposite sides of the US, so every database round trip crosses the country. The fix moves the servers, not the
database: Fly to `sjc` (San Jose), Vercel functions to `pdx1` (Portland). No data moves, nothing is down, and going back
takes minutes. Decided by Jude on 2026-12-16 (move the servers to the database, not the database to the servers).

Why `sjc` and not Seattle: Fly is consolidating to six regions in early 2027; `sjc` and `iad` are kept, and Fly is moving
its closing West Coast regions into `sjc` (https://fly.io/changelog/2027-region-consolidation.md). `pdx1` is Vercel's
region nearest Oregon (https://vercel.com/docs/functions/configuring-functions/region).

## What the change is

- `backend/fly.toml`: `primary_region = 'sjc'`. `min_machines_running = 1` counts machines in the primary region only,
  so the setting must name the region the machines are actually in (that is why the steps below add `sjc` machines
  before this merges, and remove the `iad` ones after).
- `web/vercel.json`: `"regions": ["pdx1"]` for the web app's server functions (they call both the API and Supabase).

## Checking the gain

The API's end line carries `db_calls` and `db_ms` per request (docs/ops/LOGS.md). Compare `db_ms` for the same paths
before and after the move in `fly logs` or Axiom; the load test (docs/ops/LOAD-TEST.md) shows the same comparison
locally with `DB_RTT_MS`.

Students on the East Coast get a little more time between their browser and the API, once per request instead of once
per database round trip.

## Risk

- Low: same image, same secrets, same database. Fly routes each student to the nearest running machine.
- During the window both regions run (4 machines): a few cents.
- Background Canvas sync calls Canvas servers (mostly AWS us-east) from the West Coast: slightly slower background
  jobs, not visible to students.
- `sjc` takes on Fly's closing West Coast regions from February 2027: watch machine start times then.
- The smoke timer app (`ops/smoke-timer`, `cordia-smoke-timer`) stays in `iad`; it is a client, so it now also tests
  the cross-country path.

## Steps (Jude, about 15 minutes, after this PR is reviewed and before it merges)

Run from `~/cordia-classroom/backend` with `fly` signed in. Nothing here changes code; the PR merge does that.

1. See what runs now:
   `fly status -a autostudy-ai` (2 machines in `iad`; note their ids).
2. Add two machines in San Jose (same image and config; the `iad` ones keep running):
   `fly scale count 2 --region sjc -a autostudy-ai`
   flyctl shows its plan before it acts: it should add 2 in `sjc` and leave `iad` alone.
3. Check each new machine answers (they may auto-stop while idle; a request starts them). With the `sjc` ids from
   `fly status -a autostudy-ai`:
   `curl -s -H 'fly-force-instance-id: <sjc id>' https://autostudy-ai.fly.dev/ -o /dev/null -w '%{http_code}\n'` → `200`
   for each. A plain curl may only reach Virginia, so it doesn't prove San Jose works.
4. Merge this PR. The deploy workflow deploys to all four machines, runs the Tutor smoke test, and now counts the
   `sjc` machines for `min_machines_running`. Vercel redeploys the web app with its functions in `pdx1`.
5. Pick a quiet time with no study set being built (Supabase SQL editor:
   `select count(*) from generation_jobs where status = 'running';` → `0`; a job on a removed machine is only picked up
   again after 20 minutes). Make sure an `sjc` machine is running, since the background workers (study-set jobs, sync)
   live on running machines: `fly machine start <sjc id> -a autostudy-ai`, then `fly status` shows it `started`.
   Then remove the Virginia machines, one at a time, with the ids from step 1:
   `fly machine stop <id> -a autostudy-ai` then `fly machine destroy <id> -a autostudy-ai`.
6. Check: `fly status -a autostudy-ai` shows 2 machines in `sjc`; the deploy summary in Vercel shows functions in
   `pdx1`; `fly logs -a autostudy-ai` shows `Request end` lines with lower `db_ms`; the scheduled smoke stays green.

## Rollback (about 5 minutes)

- Web only: Vercel dashboard, Deployments, "Instant Rollback" to the previous deployment (or revert the PR).
- API: `fly scale count 2 --region iad -a autostudy-ai`, wait for healthy, revert the PR (puts `primary_region` back
  to `iad` and redeploys), then stop and destroy the `sjc` machines as in step 5.

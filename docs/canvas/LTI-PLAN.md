# Canvas LTI 1.3 plan (SCALE1, area 4)

Goal: Classroom runs as a real Canvas app. A school installs it once, students and instructors open it from a course
without a second sign-in, rosters and grades flow both ways, and each school's data, settings and bill are its own. This
is also what Instructure's partner review and a school's IT security review look at.

Today Classroom talks to Canvas only with a student's own API token (`backend/services/canvas_client.py`, read-only
allowlist, encrypted at rest), and the site refuses to be framed (`frame-ancestors 'none'`, `X-Frame-Options: DENY` in
`web/next.config.js`). Some schools (`canvas_school_policy`) forbid student tokens, so today those students can't connect
at all. LTI fixes that: the school grants access, not the student.

What already exists and is reused: `schools` (name, Canvas domain, email domains), `classes` / `class_terms` /
`class_memberships`, instructor `classrooms` with members and items, Stripe billing per student, the Tutor and quizzes.

## How a launch works (LTI 1.3 + LTI Advantage)

1. The school's Canvas admin adds a Developer Key (LTI key) from our JSON config URL and installs the app in the account
   or a course. Canvas gives a client id and a deployment id per install.
2. A student clicks "Cordia" in a course. Canvas calls our login URL (OIDC third-party login). We answer with a redirect
   to Canvas's authorize endpoint carrying a `state` and `nonce` we keep.
3. Canvas posts back a signed `id_token` (a JWT). We check: signature against Canvas's public keys, issuer
   `https://canvas.instructure.com`, audience = our client id, a known deployment id, expiry, nonce used once, state
   matches. The token carries the student's LTI user id, name and email (if the key allows), roles and the course.
4. We find or create the Classroom account for that (issuer, deployment, LTI user id), sign them in, and show the right
   page inside the Canvas iframe.

LTI Advantage adds three services, called server to server with a short-lived token we get by signing a JWT with our
own private key (client credentials grant):
- Names and Role Provisioning (NRPS): the course roster with roles, for classrooms and seat counts.
- Assignment and Grade Services (AGS): create a line item for a Cordia quiz and post scores to the Canvas gradebook.
- Deep Linking: an instructor picks a guide, quiz or Tutor link in Cordia and Canvas places it in a module or assignment.

Canvas values (confirm against the developer key docs when L2 starts): issuer `https://canvas.instructure.com` for all
Instructure-hosted schools; authorize endpoint `https://sso.canvaslms.com/api/lti/authorize_redirect` (the older
canvas.instructure.com address still works). Sources:
https://developerdocs.instructure.com/services/canvas/external-tools/lti/file.lti_launch_overview

## Working inside the Canvas iframe

- Third-party cookies are blocked in Safari and increasingly in Chrome, so the login `state` can't rely on a cookie.
  Canvas supports LTI Platform Storage (`lti_storage_target` on the login request; `lti.put_data` / `lti.get_data`
  postMessage calls), which we use first, with a cookie (`SameSite=None; Secure; Partitioned`) as the fallback.
- After launch the web app keeps its session in memory for that frame (the Supabase session we mint at launch, never a
  third-party cookie), and offers "Open in a new tab" for the full app.
- Framing is allowed only on the LTI pages (`/lti/*`), and only by the launching school's Canvas address plus
  `*.instructure.com`: `frame-ancestors` is set per response from the registration. Every other page keeps
  `frame-ancestors 'none'`.
- Signing in: Supabase can't take an outside identity directly, so the launch handler links the LTI user to a Supabase
  user (created through the admin API on first launch) and mints that user's session server-side. L3 proves the exact
  mechanism in a spike before anything else is built on it.

## Multi-tenant by school

- `lti_registrations` (issuer, client id, auth/token/keys URLs, school id) and `lti_deployments` (deployment id,
  registration, account or course install). A launch from an unknown deployment is refused.
- `lti_users` (issuer, deployment, LTI user id → Supabase user id, school id). One student in two schools is two links.
- `school_admins` (school id, user id) and `school_settings` (Tutor on/off, allowed features, data retention, rate
  limits, billing contact).
- Every school-owned row carries `school_id`; RLS rules and the backend's access gates (`backend/access.py`) check it,
  so an instructor or admin only ever sees their own school. The existing per-student data keeps its owner rule.
- Billing per school: a Stripe customer per school, an annual seat count from NRPS active learners, and the per-student
  plan check (`services/entitlements.py`) answering "covered by your school" for those students.
- Per-school limits plug into the shared rate limiter as one more key.

## The pull requests, in order

Each is its own PR with tests; database changes go to Jude as SQL first; nothing is enabled for a school until L9.

| PR | What | Depends on | Needs from Jude |
|---|---|---|---|
| L0 | Test Canvas: a Canvas instance we can add developer keys to. Options: Instructure's partner sandbox (partner program), a school pilot's test instance, or the open-source Canvas in Docker on a staging machine | — | Pick one (cost/time) |
| L1 | Tables: `lti_registrations`, `lti_deployments`, `lti_users`, `school_admins`, `school_settings`, `school_id` where needed; RLS | — | Review SQL |
| L2 | Our tool's keys (private key as a Fly secret, public JWKS at `/lti/jwks`), JSON config URL, OIDC login + launch validation (signature, iss/aud/deployment, nonce once, state), with a fake platform in tests | L1 | Add the key secret |
| L3 | Account linking and session inside the iframe; Platform Storage with cookie fallback; per-registration `frame-ancestors` on `/lti/*` only; "Open in a new tab" | L2 | — |
| L4 | Deep Linking: instructor picks a guide, quiz or Tutor link; signed Deep Linking response | L3 | — |
| L5 | NRPS roster sync into classrooms and seat counts (daily and on launch), roles mapped to student/instructor | L3 | — |
| L6 | AGS: line items for Cordia quizzes, score passback, retries with backoff, an audit row per score sent | L4, L5 | — |
| L7 | School admin page: settings, roster, usage, per-school limits; school-scoped access gates | L1, L5 | — |
| L8 | Billing per school (Stripe customer, seats from NRPS, invoices) | L5, L7 | Pricing decision |
| L9 | Pilot with one school, then certification and listing prep (below) | all | School contact |

## What Instructure and schools will ask for

Prepare these alongside the build; most are documents, not code.
- 1EdTech LTI Advantage certification (LTI 1.3 core, Deep Linking, NRPS, AGS), the usual bar for Canvas partners.
- Instructure partner program application and listing (Canvas app listing, partner sandbox access).
- Security review: HECVAT (higher-ed security questionnaire), pentest summary, incident response and backup policy.
- Accessibility: WCAG 2.1 AA conformance and a VPAT/ACR (area 5).
- Privacy: FERPA "school official" terms in a data processing agreement, a student data privacy agreement (many states
  use the SDPC model), data retention and deletion per school, and subprocessors listed (Anthropic, Supabase, Fly,
  Vercel, Stripe).
- Uptime and support: status page, error monitoring, a support contact and response times.

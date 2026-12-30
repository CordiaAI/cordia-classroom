// "Your own" background in Make it yours (W1). POST { step: 'start' } -> { path, uploadUrl }: the browser PUTs the
// photo straight to storage (so no photo passes through here and Vercel's 4.5 MB limit never applies), then
// POST { step: 'finish', path } -> { path, url, expiresAt } checks it and removes older ones. GET ?path= -> a fresh
// signed link to the student's own photo. DELETE removes it. Server env: SUPABASE_SERVICE_ROLE_KEY.
// lib/server/wallpapers.mjs.
import { createWallpapers } from '../../lib/server/wallpapers.mjs';
import { withAppTokensOnly } from '../../lib/server/connectedApps.mjs';
import { errorLabel } from '../../lib/server/safeLog.mjs';

export const config = { api: { bodyParser: { sizeLimit: '2kb' } } };

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST, DELETE');
    return res.status(405).json({ detail: 'Method not allowed' });
  }
  try {
    const store = createWallpapers();
    const authorization = req.headers.authorization || '';
    const step = req.body?.step;
    const result = req.method === 'POST' ? (step === 'start' ? await store.start(authorization, req.body) : step === 'finish' ? await store.finish(authorization, req.body) : { status: 400, body: { detail: 'Unknown step' } })
      : req.method === 'GET' ? await store.link(authorization, String(req.query.path || ''))
        : await store.remove(authorization);
    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error('[wallpaper]', errorLabel(error));
    return res.status(500).json({ detail: "The photo didn't upload. Try again." });
  }
}

export default withAppTokensOnly(handler);

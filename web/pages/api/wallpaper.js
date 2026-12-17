// "Your own" background in Make it yours (W1). POST { image: data URL } -> { path, url, expiresAt } in the
// private "wallpapers" bucket (one per student; older ones are removed). GET ?path= -> a fresh signed link to the
// student's own photo. DELETE removes it. Server env: SUPABASE_SERVICE_ROLE_KEY. lib/server/wallpapers.mjs.
import { createWallpapers } from '../../lib/server/wallpapers.mjs';
import { withAppTokensOnly } from '../../lib/server/connectedApps.mjs';

// A 3 MB photo as base64 is about 4 MB; Vercel refuses any request over 4.5 MB before this runs.
export const config = { api: { bodyParser: { sizeLimit: '4.5mb' } } };

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST, DELETE');
    return res.status(405).json({ detail: 'Method not allowed' });
  }
  try {
    const store = createWallpapers();
    const authorization = req.headers.authorization || '';
    const result = req.method === 'POST' ? await store.upload(authorization, req.body || {})
      : req.method === 'GET' ? await store.link(authorization, String(req.query.path || ''))
        : await store.remove(authorization);
    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error('[wallpaper]', error?.message || error);
    return res.status(500).json({ detail: "The photo didn't upload. Try again." });
  }
}

export default withAppTokensOnly(handler);

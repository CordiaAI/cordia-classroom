// Visuals. GET: visuals left this month. POST { text, context, theme, redraw?, resume?, request?, allow3d? }:
// make a visual (redraw 1-3 asks for a new drawing of the same text). Claude writes it as a spec the
// page draws (lib/server/claudeVisual.mjs); allow3d lets it pick an interactive 3D scene.
// Server env (never sent to the browser): ANTHROPIC_API_KEY, SUPABASE_SERVICE_ROLE_KEY (storage, cache
// and usage), and who gets them: VISUAL_CLAUDE_USERS (comma-separated user ids) or VISUAL_ENGINE=claude
// (everyone). Everyone else gets Napkin (NAPKIN_API_KEY, NAPKIN_STYLE_ID), whose slow drawings answer
// { status: 'pending', resume } and are called again.
import { createVisualService } from '../../lib/server/napkinVisual.mjs';
import { withAppTokensOnly } from '../../lib/server/connectedApps.mjs';

export const config = { maxDuration: 60 };

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const service = createVisualService();
  const authorization = req.headers.authorization || '';
  try {
    let result;
    if (req.method === 'GET') result = await service.usageFor(authorization);
    else if (req.method === 'POST') {
      const { text, context, theme, redraw, resume, request, allow3d } = req.body || {};
      result = await service.generate({ authorization, text, context, theme, redraw, resume, request: typeof request === 'string' ? request : '', allow3d: allow3d === true });
    } else {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({ detail: 'Method not allowed' });
    }
    return res.status(result.httpStatus).json(result.body);
  } catch (error) {
    console.error('[visual]', error?.message || error);
    return res.status(200).json({ status: 'fallback', reason: 'server_error' });
  }
}

export default withAppTokensOnly(handler);

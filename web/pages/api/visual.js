// Visuals. GET: visuals left this month. POST { text, context, theme, redraw?, resume?, request?, detail?, allow3d? }:
// make a visual (redraw 1-3 asks for a new drawing of the same text; purpose: 'card' makes a flashcard's). Claude writes it as a spec the
// page draws (lib/server/claudeVisual.mjs); allow3d lets it pick an interactive 3D scene.
// Server env (never sent to the browser): ANTHROPIC_API_KEY, SUPABASE_SERVICE_ROLE_KEY (storage, cache
// and usage), and who gets them: VISUAL_CLAUDE_USERS (comma-separated user ids) or VISUAL_ENGINE=claude
// (everyone). Everyone else gets Napkin (NAPKIN_API_KEY, NAPKIN_STYLE_ID), whose slow drawings answer
// { status: 'pending', resume } and are called again. With stream: true, a Claude visual answers as
// NDJSON lines while it is written ({ type: 'start' | 'part' | 'retry' }) and ends with
// { type: 'done', ...the usual body }, so a 3D model can be built in front of the student.
import { keepAlive } from '../../lib/server/keepAlive.mjs';
import { createVisualService } from '../../lib/server/napkinVisual.mjs';
import { screenRequest } from '../../lib/server/visualScreen.mjs';
import { withAppTokensOnly } from '../../lib/server/connectedApps.mjs';
import { errorLabel } from '../../lib/server/safeLog.mjs';

// Room for one more try when Claude's first answer can't be used (lib/server/claudeVisual.mjs).
export const config = { maxDuration: 150 };

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const service = createVisualService();
  const authorization = req.headers.authorization || '';
  try {
    let result;
    if (req.method === 'GET') result = await service.usageFor(authorization);
    else if (req.method === 'POST') {
      const { text, context, theme, redraw, resume, request, detail, allow3d, stream, purpose } = req.body || {};
      // This route has room (maxDuration) for a long 3D answer and one more try. purpose 'card': a flashcard's
      // visual (a drawing, baked light and dark; Claude accounts only).
      const ask = { authorization, text, context, theme, redraw, resume, request: typeof request === 'string' ? request : '', detail: detail === 'detailed' ? 'detailed' : 'basic', allow3d: allow3d === true, forCard: purpose === 'card', timeoutMs: 75000, budgetMs: 140000 };
      // The student closed the page: stop Claude rather than finish (and count) a visual nobody sees.
      const gone = new AbortController();
      // On Vercel this needs supportsCancellation (web/vercel.json); then a cancelled request errors with 'aborted'.
      res.on('close', () => { if (!res.writableEnded) gone.abort(); });
      req.on('error', error => { if (error?.message === 'aborted') gone.abort(); });
      ask.signal = gone.signal;
      if (ask.request.trim()) {
        const screened = await screenRequest(authorization, ask.request);
        if (screened.crisis) return res.status(200).json({ status: 'crisis', reply: screened.reply });
        if (screened.unavailable) return res.status(503).json({ status: 'fallback', reason: 'screen_unavailable', detail: "We couldn't check your request just now, so nothing was drawn. Try again in a moment." });
        if (gone.signal.aborted) return res.end();
      }
      if (stream === true) return streamed(res, service, ask);
      result = await keepAlive(service.generate(ask));
    } else {
      res.setHeader('Allow', 'GET, POST');
      return res.status(405).json({ detail: 'Method not allowed' });
    }
    return res.status(result.httpStatus).json(result.body);
  } catch (error) {
    console.error('[visual]', errorLabel(error));
    return res.status(200).json({ status: 'fallback', reason: 'server_error' });
  }
}

// Progress lines go out as soon as Claude writes them; the last line is the result. Napkin, the
// cache and errors simply send that last line.
async function streamed(res, service, ask) {
  let open = false;
  const line = value => {
    if (!open) {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
      open = true;
    }
    res.write(`${JSON.stringify(value)}\n`);
  };
  try {
    const result = await keepAlive(service.generate({ ...ask, onEvent: event => line(event) }));
    if (ask.signal.aborted) return res.end();
    // Before anything was sent the status code still says what happened (401, 402...).
    if (!open) return res.status(result.httpStatus).json(result.body);
    line({ type: 'done', httpStatus: result.httpStatus, ...result.body });
  } catch (error) {
    console.error('[visual]', errorLabel(error));
    if (!open) return res.status(200).json({ status: 'fallback', reason: 'server_error' });
    line({ type: 'done', httpStatus: 200, status: 'fallback', reason: 'server_error' });
  }
  return res.end();
}

export default withAppTokensOnly(handler);

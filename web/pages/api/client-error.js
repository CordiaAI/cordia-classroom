import { clientErrorLine, cursorMissLine } from '../../lib/server/reportPrivacy.mjs';

// Logs uncaught browser errors so they show up in Vercel runtime logs ("Client error"): the kind of error, the route
// pattern and places in our own code. Never its text, an address or an id (lib/server/reportPrivacy.mjs).
export default function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).end();
  }
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  // Cordia's cursor went straight to a place instead of clicking a step (lib/errorReport.js reportCursorMiss): its own
  // line, so production misses can be counted and the registry fixed.
  if (body?.kind === 'cursor-miss') console.error('Cursor miss', JSON.stringify(cursorMissLine(body)));
  else console.error('Client error', JSON.stringify(clientErrorLine(body)));
  return res.status(204).end();
}

export const config = { api: { bodyParser: { sizeLimit: '8kb' } } };

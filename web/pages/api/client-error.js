// Logs uncaught browser errors so they show up in Vercel runtime logs ("Client error").
// No user content: message, page path, file and line only.
const clip = (value, size) => String(value || '').slice(0, size);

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
  // line, so production misses can be counted and the registry fixed. Target ids are already stripped; no user content.
  if (body?.kind === 'cursor-miss') {
    console.error('Cursor miss', JSON.stringify({
      target: clip(body.target, 60), page: clip(body.page, 80).split('?')[0], tool: clip(body.tool, 30),
      reason: clip(body.reason, 40), layout: clip(body.layout, 10), version: clip(body.version, 40),
    }));
    return res.status(204).end();
  }
  console.error('Client error', JSON.stringify({
    message: clip(body?.message, 300),
    page: clip(body?.page, 200).split('?')[0],
    source: clip(body?.source, 200).split('?')[0],
    line: Number(body?.line) || null,
    stack: clip(body?.stack, 1200),
    version: clip(body?.version, 40),
  }));
  return res.status(204).end();
}

export const config = { api: { bodyParser: { sizeLimit: '8kb' } } };

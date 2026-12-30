import { cspLine } from '../../lib/server/reportPrivacy.mjs';

// Logs browser Content-Security-Policy violation reports so they show up in Vercel runtime logs: the rule,
// the blocked site, the route pattern and the place in our own code (lib/server/reportPrivacy.mjs).
export default function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).end();
  }
  // lib/cspReport.mjs sends JSON. A page opened before the policy lost its report-uri sends application/csp-report,
  // which Next leaves as a raw string.
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  console.warn('CSP violation', JSON.stringify(cspLine(body)));
  return res.status(204).end();
}

export const config = { api: { bodyParser: { sizeLimit: '8kb' } } };

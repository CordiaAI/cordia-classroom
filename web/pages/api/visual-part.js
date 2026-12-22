// POST { title, alt, request, part, parts, deeper }: an explanation of one part of a visual the
// student clicked. Signed in, and limited per student (lib/server/partExplain.mjs).
import { createPartExplain } from '../../lib/server/partExplain.mjs';
import { withAppTokensOnly } from '../../lib/server/connectedApps.mjs';

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ detail: 'Method not allowed' });
  }
  const result = await createPartExplain().explain(req.headers.authorization || '', req.body || {});
  for (const [name, value] of Object.entries(result.headers || {})) res.setHeader(name, value);
  return res.status(result.status).json(result.body);
}

export default withAppTokensOnly(handler);

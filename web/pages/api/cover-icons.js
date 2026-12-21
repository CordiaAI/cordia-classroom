// POST { name, titles }: the three subject icons for a class's cover, picked by a small AI call
// from the fixed list in lib/coverDesign.mjs (keyword picks when the AI isn't set up or fails).
// Signed in, and limited per student (lib/server/coverIcons.mjs).
import { createCoverIcons } from '../../lib/server/coverIcons.mjs';
import { withAppTokensOnly } from '../../lib/server/connectedApps.mjs';

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ detail: 'Method not allowed' });
  }
  const result = await createCoverIcons().pick(req.headers.authorization || '', req.body || {});
  for (const [name, value] of Object.entries(result.headers || {})) res.setHeader(name, value);
  return res.status(result.status).json(result.body);
}

export default withAppTokensOnly(handler);

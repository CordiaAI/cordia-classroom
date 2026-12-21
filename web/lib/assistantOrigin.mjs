// Cordia Assistant is its own app at ASSISTANT_ORIGIN (default https://assistant.cordiaai.io), with the same
// Supabase sign-in as Classroom. One env var says where it lives:
//   - links from Classroom (Open Cordia Assistant, Add Cordia Assistant) go to it,
//   - the backend lets it read the student's plan (backend/main.py, CORS),
//   - and Classroom keeps forwarding /assistant/* (its API, Twilio webhooks, legal pages) to it.
// ASSISTANT_URL, the older name for the forwarding target, still wins for /assistant/* while it is set, so the
// texting keeps working until assistant.cordiaai.io serves the Assistant; then ASSISTANT_URL can be removed.

export const DEFAULT_ASSISTANT_ORIGIN = 'https://assistant.cordiaai.io';

// An https origin with no path (a trailing slash is dropped), else null.
export function cleanOrigin(value) {
  const text = String(value || '').trim().replace(/\/+$/, '');
  return /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(text) ? text.toLowerCase() : null;
}

// Where students open the Assistant. Read at build time in next.config.js and handed to the browser as
// NEXT_PUBLIC_ASSISTANT_ORIGIN.
export function assistantOrigin(env = process.env) {
  return cleanOrigin(env.ASSISTANT_ORIGIN) || cleanOrigin(env.NEXT_PUBLIC_ASSISTANT_ORIGIN) || DEFAULT_ASSISTANT_ORIGIN;
}

// Where /assistant/* is forwarded, or null for no forwarding (local dev without the Assistant).
// Never Classroom itself: /assistant/* forwarded to Classroom would loop.
const CLASSROOM_HOSTS = /^https:\/\/(classroom\.cordiaai\.io|classroom\.cordiacode\.com)(:\d+)?$/;
export function assistantProxyTarget(env = process.env) {
  const legacy = String(env.ASSISTANT_URL || '').trim().replace(/\/+$/, '');
  if (legacy) return legacy;
  const origin = cleanOrigin(env.ASSISTANT_ORIGIN);
  return origin && !CLASSROOM_HOSTS.test(origin) ? origin : null;
}

// A page of the Assistant app, e.g. assistantAppUrl('/upgrade'). In the browser only a literal
// process.env.NEXT_PUBLIC_ASSISTANT_ORIGIN is filled in by the build, so it is read here by name.
export function assistantAppUrl(path = '', origin = cleanOrigin(process.env.NEXT_PUBLIC_ASSISTANT_ORIGIN) || DEFAULT_ASSISTANT_ORIGIN) {
  return origin + (path && !path.startsWith('/') ? '/' + path : path);
}

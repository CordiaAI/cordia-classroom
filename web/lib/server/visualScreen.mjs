// The student's own typed request gets the Tutor's crisis screen (layers 1 and 2, as POST /chat runs them) on the server, before
// anything is drawn or counted. The browser cannot skip it. { crisis, reply } -> the supportive reply; the screen
// unreachable or not answering -> the typed request is refused (nothing is drawn), never let through.
export async function screenRequest(authorization, request, { fetchImpl = globalThis.fetch, env = process.env } = {}) {
  const apiBase = (env.CLASSROOM_API_URL || env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/$/, '');
  try {
    const response = await fetchImpl(`${apiBase}/tutor/crisis-screen`, {
      method: 'POST',
      headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: request.slice(0, 20000), light: true }),
      signal: AbortSignal.timeout(15000),
    });
    const data = response.ok ? await response.json().catch(() => null) : null;
    if (data && data.crisis === true && typeof data.reply === 'string' && data.reply) return { crisis: true, reply: data.reply };
    if (data && data.crisis === false) return { crisis: false };
  } catch { /* falls through: unreachable */ }
  return { unavailable: true };
}

// A fake of the month's AI budget in the database (supabase/migrations/*_ai_budget.sql): `mode` is what ai_budget_start
// answers, 'missing' is a database without the migration, 'down' is one that can't be read.
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function fakeBudget(mode = 'full') {
  const state = { mode, started: [], finished: [], usage: [] };
  function handle(url, init = {}) {
    if (url.endsWith('/rest/v1/rpc/ai_budget_start')) {
      if (state.mode === 'missing') return json({ code: 'PGRST202', message: 'Could not find the function public.ai_budget_start' }, 404);
      if (state.mode === 'down') return new Response('boom', { status: 500 });
      state.started.push(JSON.parse(init.body));
      return json({ mode: state.mode });
    }
    if (url.endsWith('/rest/v1/rpc/ai_budget_finish')) { state.finished.push(JSON.parse(init.body).p_key); return new Response(null, { status: 204 }); }
    if (url.endsWith('/rest/v1/usage_events') && init.method === 'POST') { state.usage.push(JSON.parse(init.body)); return new Response('', { status: 201 }); }
    return null;
  }
  return { state, handle };
}

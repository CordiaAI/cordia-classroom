// A fake of the shared store the AI routes meter against (lib/server/aiMeter.mjs): usage_events rate rows and the
// usage_ledger functions, with the database's rules (one use per key, a limit per feature). Used by the route tests.
import { fakeBudget } from './budget-fake.mjs';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function fakeMeterStore({ light = 0, hasReserve = true, hasRate = true, hasCharge = true, chargeFails = 0, readFails = false, mode = 'full' } = {}) {
  const budget = fakeBudget(mode);
  const state = { events: [], ledger: [], released: [], audio: [], rates: [], nextId: 1, used: { light }, hasReserve, hasRate, hasCharge, chargeFails, readFails, budget: budget.state };
  const usedOf = feature => (state.used[feature] || 0) + state.ledger.filter(row => row.feature === feature).length;
  function handle(url, init = {}) {
    const body = () => JSON.parse(init.body || '{}');
    if (url.includes('/rpc/ai_budget_')) return budget.handle(url, init);
    if (url.includes('/rest/v1/usage_events') && init.method === 'POST') {
      if (state.readFails) return new Response('boom', { status: 500 });
      const row = body();
      const id = state.nextId++;
      state.events.push({ ...row, id, at: Date.now() });
      return String(init.headers?.Prefer || '').includes('representation') ? json([{ id }], 201) : new Response('', { status: 201 });
    }
    if (url.includes('/rest/v1/usage_events?id=eq.') && init.method === 'DELETE') {
      state.events = state.events.filter(row => row.id !== Number(/id=eq\.(\d+)/.exec(url)[1]));
      return new Response('', { status: 204 });
    }
    if (url.includes('/rest/v1/usage_events?')) {
      if (state.readFails) return new Response('boom', { status: 500 });
      const feature = decodeURIComponent(/feature=eq\.([^&]+)/.exec(url)?.[1] || '');
      const user = decodeURIComponent(/user_id=eq\.([^&]+)/.exec(url)?.[1] || '');
      const since = Date.parse(decodeURIComponent(/created_at=gte\.([^&]+)/.exec(url)?.[1] || '1970-01-01'));
      const prefix = decodeURIComponent(/model=like\.([^&]+)/.exec(url)?.[1] || '').replace(/\*$/, '');
      const hits = state.events.filter(row => row.feature === feature && row.user_id === user && row.at >= since && String(row.model || '').startsWith(prefix));
      return new Response(JSON.stringify(hits.map(row => ({ id: row.id, prompt_tokens: row.prompt_tokens }))), { status: 206, headers: { 'content-range': `0-0/${hits.length}`, 'content-type': 'application/json' } });
    }
    if (url.endsWith('/rpc/reserve_feature_usage')) {
      if (!state.hasReserve) return json({ code: 'PGRST202', message: 'Could not find the function public.reserve_feature_usage' }, 404);
      const { p_feature: feature, p_request_key: key, p_limit: limit } = body();
      if (state.ledger.some(row => row.key === key)) return json(true);
      if (usedOf(feature) >= limit) return json(false);
      state.ledger.push({ feature, key });
      return json(true);
    }
    if (url.endsWith('/rpc/release_feature_usage')) {
      state.released.push(body().p_request_key);
      state.ledger = state.ledger.filter(row => row.key !== body().p_request_key);
      return json(null, 204);
    }
    if (url.endsWith('/rpc/feature_usage_counts')) {
      if (state.readFails) return json({ message: 'boom' }, 500);
      return json(['light', 'lecture_minute'].map(feature => ({ feature, used: usedOf(feature) })));
    }
    if (url.endsWith('/rpc/record_feature_usage')) {
      const { p_feature: feature, p_request_key: key } = body();
      if (!state.ledger.some(row => row.key === key)) state.ledger.push({ feature, key });
      return json(true);
    }
    if (url.endsWith('/rpc/take_ai_rate')) {
      if (state.readFails) return json({ message: 'boom' }, 500);
      if (!state.hasRate) return json({ code: 'PGRST202', message: 'Could not find the function public.take_ai_rate' }, 404);
      const { p_user_id: user, p_route: route, p_windows_s: windows, p_maxes: maxes } = body();
      const full = windows.some((seconds, i) => state.rates.filter(row => row.user === user && row.route === route && row.at > Date.now() - seconds * 1000).length >= maxes[i]);
      if (!full) state.rates.push({ user, route, at: Date.now() });
      return json(!full);
    }
    if (url.endsWith('/rpc/charge_lecture_audio')) {
      if (!state.hasCharge) return json({ code: 'PGRST202', message: 'Could not find the function public.charge_lecture_audio' }, 404);
      if (state.chargeFails > 0) { state.chargeFails -= 1; return json({ message: 'boom' }, 500); }
      state.audio.push(body());
      return json(1);
    }
    return null;
  }
  return { state, handle };
}

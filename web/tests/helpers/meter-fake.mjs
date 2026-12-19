// A fake of the shared store the AI routes meter against (lib/server/aiMeter.mjs): usage_events rate rows and the
// usage_ledger functions, with the database's rules (one use per key, a limit per feature). Used by the route tests.
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function fakeMeterStore({ light = 0, hasReserve = true, readFails = false } = {}) {
  const state = { events: [], ledger: [], released: [], audio: [], used: { light }, hasReserve, readFails };
  const usedOf = feature => (state.used[feature] || 0) + state.ledger.filter(row => row.feature === feature).length;
  function handle(url, init = {}) {
    const body = () => JSON.parse(init.body || '{}');
    if (url.includes('/rest/v1/usage_events') && init.method === 'POST') {
      if (state.readFails) return new Response('boom', { status: 500 });
      const row = body();
      state.events.push({ ...row, at: Date.now() });
      return new Response('', { status: 201 });
    }
    if (url.includes('/rest/v1/usage_events?')) {
      if (state.readFails) return new Response('boom', { status: 500 });
      const feature = decodeURIComponent(/feature=eq\.([^&]+)/.exec(url)?.[1] || '');
      const user = decodeURIComponent(/user_id=eq\.([^&]+)/.exec(url)?.[1] || '');
      const since = Date.parse(decodeURIComponent(/created_at=gte\.([^&]+)/.exec(url)?.[1] || '1970-01-01'));
      const n = state.events.filter(row => row.feature === feature && row.user_id === user && row.at >= since).length;
      return new Response('[]', { status: 206, headers: { 'content-range': `0-0/${n}` } });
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
    if (url.endsWith('/rpc/charge_lecture_audio')) {
      state.audio.push(body());
      return json(1);
    }
    return null;
  }
  return { state, handle };
}

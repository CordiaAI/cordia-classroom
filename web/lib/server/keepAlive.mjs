// On Vercel a route with supportsCancellation (web/vercel.json) can be stopped the moment the student leaves. Work passed
// here still finishes: what the stopped AI call cost is written down and its held budget is given back. It is what
// waitUntil in @vercel/functions does (that package brings 22 others along). Anywhere else it does nothing.
export function keepAlive(work) {
  globalThis[Symbol.for('@vercel/request-context')]?.get?.()?.waitUntil?.(work.catch(() => {}));
  return work;
}

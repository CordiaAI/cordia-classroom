// The database function (or the older path) is not there yet: PostgREST says PGRST202, Postgres 42883.
export function functionMissing(text) {
  try {
    const code = String(JSON.parse(text)?.code || '');
    return code === 'PGRST202' || code === '42883';
  } catch {
    return /PGRST202|42883/.test(String(text || ''));
  }
}

// Browser check: the disconnect, stop, remove and delete buttons in Settings, pressed for real (mock API). Each one must
// send its call to the server and say what happened. Remove photo is in avatar-check.cjs; Slack and Dropbox are not here
// (hidden unless NEXT_PUBLIC_EXTRA_CONNECTORS=1).
//   BASE=http://localhost:3108 CHROME=/path/to/chrome node tests/qa/settings-remove-check.cjs
const { chromium } = require('playwright');
const { createState } = require('./mock-api.cjs');
const { openCell } = require('./matrix-setup.cjs');

const BASE = process.env.BASE || 'http://localhost:3108';
const CORS = { 'access-control-allow-origin': '*' };
const CANVAS = { connected: true, status: 'connected', domain: 'school.instructure.com', last4: '1234', courses: [] };
const results = [];

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const state = createState(true);
  state.linked = { gcal: true, apple_calendar: true, gdrive: true };
  state.driveLinks = [{ library_folder_id: state.folders?.[0]?.id || 'f1', drive_folder_id: 'df1', drive_folder_name: 'BIO 101 Slides' }];
  state.syncing = { gcal: true };
  const { page, context } = await openCell(browser, { base: BASE, device: 'desktop', scheme: 'light', bg: 'clouds', state });
  const errors = [];
  let sent = [];
  let refuse = false;
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => sent.push(`${request.method()} ${new URL(request.url()).pathname}`));
  const answer = (path, reply) => context.route(url => url.pathname === path && (url.port === '8000' || path.startsWith('/assistant/')), async route => {
    const json = reply(route.request().method());
    return json ? route.fulfill({ status: json.status || 200, json: json.body, headers: CORS }) : route.fallback();
  });
  let canvas = CANVAS;
  let memories = [{ id: 'm1', value: 'Wants to be a nurse', source: 'tutor' }, { id: 'm2', value: 'Plays chess', source: 'tutor' }];
  let icloud = 'active';
  await answer('/canvas/status', () => ({ body: canvas }));
  await answer('/canvas', method => {
    if (method !== 'DELETE') return null;
    if (refuse) return { status: 503, body: { detail: 'Canvas is busy. Try again.' } };
    canvas = { connected: false, courses: [] };
    return { body: { connected: false, status: 'none', settings_url: 'https://school.instructure.com/profile/settings' } };
  });
  await answer('/sync/gcal', method => method === 'DELETE' && { body: { on: false } });
  await answer('/memories', method => { if (method === 'DELETE') memories = []; return { body: { memories } }; });
  await answer('/memories/m1', () => { memories = memories.filter(item => item.id !== 'm1'); return { body: { memories } }; });
  await answer('/memory-tricks/settings', () => ({ body: { can_confirm: true, adult_confirmed: true, crude_humor: false } }));
  await answer('/age-confirmation', () => ({ body: { can_confirm: true, adult_confirmed: false, crude_humor: false } }));
  await answer('/auth/account', method => method === 'DELETE' && { body: { deleted: true } });
  await answer('/assistant/api/catalog', () => ({ body: { connectors: [{ id: 'icloud_calendar', name: 'Apple Calendar' }] } }));
  await answer('/assistant/api/me', () => ({ body: { stage: 'active', settings: { connections: [{ provider: 'icloud_calendar', status: icloud }], available: {} } } }));
  await answer('/assistant/api/connections/icloud_calendar', () => { icloud = 'revoked'; return { body: { ok: true } }; });

  await context.route(url => url.pathname === '/auth/v1/user/oauth/grants', route => (route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 200, headers: { ...CORS, 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } })
    : route.fulfill({ json: route.request().method() === 'DELETE' ? {} : [{ client: { id: 'c1', name: 'Claude' }, scopes: [], granted_at: '2026-12-01T10:00:00Z' }], headers: CORS })));

  await context.route(url => url.pathname === '/rest/v1/mcp_connection_activity', route => route.fulfill({ json: [], headers: { ...CORS, 'access-control-allow-headers': '*' } }));

  const button = (name, inside = page) => inside.getByRole('button', { name, exact: true });
  const confirm = () => page.locator('.confirm-danger').click();
  const open = async (section, target) => {
    await page.goto(`${BASE}/settings${section ? '?section=' + section : ''}`);
    if (target) await page.click(`[data-agent-target="settings.connector:${target}"]`);
  };
  async function check(name, call, press) {
    sent = []; errors.length = 0;
    try {
      await press();
      if (!sent.includes(call)) throw new Error('did not send ' + call);
      if (errors.length) throw new Error('page error: ' + errors[0]);
      results.push(true); console.log(`ok   ${name}`);
    } catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${[...errors, String(error.message)].join(' | ').split('\n').slice(0, 2).join(' ')}`); }
  }
  const says = text => page.getByText(text).first().waitFor({ timeout: 5000 });

  await check('Canvas: a refused Disconnect says so', 'DELETE /canvas', async () => {
    refuse = true;
    await open('connectors', 'canvas');
    await button('Disconnect').click(); await confirm();
    await says('Canvas is busy. Try again.');
    refuse = false;
  });
  await check('Canvas: Disconnect', 'DELETE /canvas', async () => {
    await open('connectors', 'canvas');
    await button('Disconnect').click(); await confirm();
    await says('Canvas disconnected. Delete the token in Canvas too');
    await button('Disconnect').waitFor({ state: 'detached', timeout: 5000 });
  });
  await check('Canvas, token expired: Disconnect', 'DELETE /canvas', async () => {
    canvas = { ...CANVAS, connected: false, status: 'needs_reconnect', last4: null };
    await open('connectors', 'canvas');
    await button('Reconnect').waitFor({ timeout: 5000 });
    await button('Disconnect').click();
    await says('Your deadlines, grades and announcements from Canvas are deleted. Your classes, guides and any calendar link stay.');
    await confirm();
    await says('Canvas disconnected. Delete the token in Canvas too');
    await button('Disconnect').waitFor({ state: 'detached', timeout: 5000 });
    await button('Reconnect').waitFor({ state: 'detached', timeout: 5000 });
  });
  await check('an app: Stop syncing', 'DELETE /sync/gcal', async () => {
    await open('connectors', 'gcal');
    await button('Stop syncing').click();
    await says('Stopped syncing.');
  });
  await check('an app: Disconnect', 'DELETE /connectors/gcal', async () => {
    await open('connectors', 'gcal');
    await button('Disconnect').click(); await confirm();
    await says('Google Calendar disconnected');
  });
  await check('Apple Calendar: Stop reading it', 'DELETE /assistant/api/connections/icloud_calendar', async () => {
    await open('connectors', 'apple_calendar');
    await button('Stop reading it').click();
    await says('no longer reads your Apple Calendar');
  });
  await check('Google Drive: unlink a folder', 'DELETE /drive/links/' + state.driveLinks[0].library_folder_id, async () => {
    await open('connectors', 'gdrive');
    await button('Unlink BIO 101 Slides').click();
    await says('Unlinked.');
  });
  await check('an AI app: Disconnect', 'DELETE /auth/v1/user/oauth/grants', async () => {
    await open('connectors');
    await button('Disconnect Claude').click(); await confirm();
    await says('Claude was disconnected.');
  });
  await check('memory: forget one', 'DELETE /memories/m1', async () => {
    await open('tutor');
    await button('Forget: Wants to be a nurse').click();
    await button('Forget: Wants to be a nurse').waitFor({ state: 'detached', timeout: 5000 });
  });
  await check('memory: Clear all', 'DELETE /memories', async () => {
    await open('tutor');
    await button('Clear all').click(); await confirm(); await says('Press again to clear all'); await page.waitForTimeout(600); await confirm(); // held, or pressed twice
    await says('Nothing yet.');
  });
  await check('Remove my 18+ confirmation', 'PUT /age-confirmation', async () => {
    await open('tutor');
    await button('Remove my 18+ confirmation').click();
    await button('Remove my 18+ confirmation').waitFor({ state: 'detached', timeout: 5000 });
  });
  await check('Delete account', 'DELETE /auth/account', async () => {
    await open('');
    await button('Delete account').click();
    await page.fill('.delete-sheet input', 'DELETE');
    await page.click('.delete-confirm');
    await page.waitForURL(/deleted=1/, { timeout: 10000 });
  });

  await browser.close();
  const failed = results.filter(ok => !ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

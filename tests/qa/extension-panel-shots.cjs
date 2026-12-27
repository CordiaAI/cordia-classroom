// Screenshots of the extension's side panel (the real unpacked extension) for EXT-LOOK reviews.
// node tests/qa/extension-panel-shots.cjs <out-dir> [width] [height]
// Each shot signs in a sample account, keeps a look for it (panel-look.js keepLook), reloads so first paint draws it, and fills the panel with a sample Tutor chat and the save bubble.
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { blockLive } = require('./no-live.cjs');

const OUT = process.argv[2] || 'shots';
const WIDTH = Number(process.argv[3]) || 400;
const HEIGHT = Number(process.argv[4]) || 820;
const ONLY = process.env.SHOTS ? process.env.SHOTS.split(',') : null;
const WALL = process.env.WALL_URL || '';
// The sample account the shots are kept for (look-boot.js draws a kept look only for the signed-in account).
const SHOT_USER = '00000000-0000-4000-8000-000000000000';
const tokenFor = sub => ['e30', Buffer.from(JSON.stringify({ sub })).toString('base64url'), 'sig'].join('.');

const LOOKS = {
  'default-light': null,
  'default-dark': { appearance: 'dark' },
  'ocean-dusk-light': { accent: 'ocean', bg: 'dusk', appearance: 'light' },
  'plum-meadow-dark': { accent: 'plum', bg: 'meadow', appearance: 'dark', glass: 'clear' },
  'custom-paper-light-large': { accent: 'custom', customAccent: '#B4235A', bg: 'paper', appearance: 'light', size: 'large', font: 'bookish' },
  'solid-dark-friendly': { accent: 'teal', glass: 'solid', appearance: 'dark', font: 'friendly' },
  'paper-clay-light': { accent: 'paperclay', bg: 'paper', look: 'paper-clay', font: 'paper', glass: 'solid', appearance: 'light' },
  'paper-clay-dark': { accent: 'paperclay', bg: 'paper', look: 'paper-clay', font: 'paper', glass: 'solid', appearance: 'dark' },
  'wallpaper-light': { bg: 'own', appearance: 'light', wallpaper: { path: '00000000-0000-4000-8000-000000000000/00000000-0000-4000-8000-000000000001.webp', x: 30, y: 50, dim: 0, z: 1 } },
  'wallpaper-dark-dim': { bg: 'own', appearance: 'dark', wallpaper: { path: '00000000-0000-4000-8000-000000000000/00000000-0000-4000-8000-000000000001.webp', x: 30, y: 50, dim: 40, z: 1.4 } },
};

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const extensionPath = path.join(__dirname, '..', '..', 'extension');
  const context = await chromium.launchPersistentContext('', {
    executablePath: process.env.CHROMIUM || undefined,
    headless: true,
    args: ['--headless=new', `--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    deviceScaleFactor: 2,
    viewport: { width: WIDTH, height: HEIGHT },
  });
  try {
    await blockLive(context);
    // The panel checks the sign-in with Classroom's API and Supabase on open: both accept or ignore this sample token,
    // so the kept look stays (the account read answers 401, which keeps what is kept).
    await context.route('https://autostudy-ai.fly.dev/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ email: 'student@example.edu' }) }));
    await context.route('https://xoolkofwihjasrvjpbrs.supabase.co/**', route => route.fulfill({ status: 401, body: '{}' }));
    // A photo for the "Your own" shots: WALL_FILE is served at WALL_URL (an https address, as a signed link is).
    if (WALL && process.env.WALL_FILE) await context.route(WALL, route => route.fulfill({ path: process.env.WALL_FILE, contentType: 'image/webp' }));
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    const id = new URL(worker.url()).host;
    const page = await context.newPage();
    const url = `chrome-extension://${id}/popup.html`;
    await page.goto(url);
    for (const [name, look] of Object.entries(LOOKS)) {
      if (ONLY && !ONLY.includes(name)) continue;
      await page.emulateMedia({ colorScheme: process.env.DEVICE_DARK || (look && look.appearance === 'dark' && !look.bg && process.env.BEFORE) ? 'dark' : 'light' });
      await page.evaluate(async ([settings, wall, user, token]) => {
        await chrome.storage.local.remove(['panelLook', 'look']);
        await chrome.storage.local.set({ authToken: token });
        if (!settings) return;
        const look = await import('/panel-look.js');
        await look.keepLook(settings, wall && settings.wallpaper ? { p: settings.wallpaper.path, u: wall, e: Date.now() + 864e5 } : null, user);
      }, [look, WALL, SHOT_USER, tokenFor(SHOT_USER)]);
      await page.reload();
      await page.waitForTimeout(400);
      await page.evaluate(() => {
        document.getElementById('page-title').textContent = 'Cellular respiration: glycolysis, the Krebs cycle and the electron transport chain';
        const status = document.getElementById('status-text');
        status.textContent = 'Connected as student@example.edu';
        document.getElementById('connect').hidden = true;
        const messages = document.getElementById('tutor-messages');
        messages.replaceChildren();
        const add = (role, text) => { const p = document.createElement('p'); p.className = `tutor-message ${role}`; p.textContent = text; messages.appendChild(p); };
        add('user', 'What does the electron transport chain actually make?');
        add('assistant', 'It pumps protons across the inner mitochondrial membrane, and ATP synthase uses that gradient to make most of the cell\u2019s ATP, about 26 to 28 per glucose.');
        document.getElementById('make-guide').disabled = false;
        document.getElementById('tutor-input').disabled = false;
        document.getElementById('tutor-send').disabled = false;
        document.getElementById('guide-title').textContent = 'Cellular respiration';
        document.getElementById('save-bubble').hidden = false;
        document.querySelectorAll('.step').forEach((step, i) => { step.dataset.state = i < 2 ? 'done' : i === 2 ? 'active' : ''; });
      });
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(OUT, `${name}.png`) });
      console.log('shot', name);
      if (!process.env.STATES || !name.startsWith('default')) continue;
      // The other states, on the default look: signed out, the Pro sheet and the full-chat notice.
      await page.evaluate(() => chrome.storage.local.remove('authToken'));
      await page.reload();
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(OUT, `${name}-signed-out.png`) });
      await page.evaluate(() => {
        const sheet = document.getElementById('upgrade-sheet');
        document.getElementById('upgrade-title').textContent = "You've used your 3 free study guides";
        document.getElementById('upgrade-body').textContent = 'Pro gives you 15 study guides and 300 Cordia Tutor replies a month; Academic Weapon gives you 100 and 1,000.';
        sheet.hidden = false;
      });
      await page.waitForTimeout(450);
      await page.screenshot({ path: path.join(OUT, `${name}-upgrade.png`) });
      await page.evaluate(() => {
        document.getElementById('upgrade-sheet').hidden = true;
        const overlay = document.createElement('div');
        overlay.className = 'tutor-full';
        overlay.innerHTML = '<div><strong>Context window filled - please start a new chat.</strong><p>In other words, I can\u2019t remember this whole chat anymore.</p><button type="button" class="sea-btn">Start new chat</button></div>';
        document.body.appendChild(overlay);
      });
      await page.waitForTimeout(450);
      await page.screenshot({ path: path.join(OUT, `${name}-full.png`) });
    }
  } finally {
    await context.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

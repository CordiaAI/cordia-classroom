// The picture on /install-extension: the real side panel next to a sample course page.
//   git archive <commit of the published version> extension | tar x -C /tmp/ext
//   EXT=/tmp/ext/extension CHROMIUM=/opt/pw-browsers/chromium node tests/qa/extension-install-shot.cjs out.png
// Then tests/qa/to-webp.py turns it into web/public/use-cases/extension-side-panel.webp. EXT is the version in the Chrome
// Web Store, not the working tree: the page shows what a student gets when they press Add to Chrome. The panel runs off the
// bottom of the picture, as a taller window would.
const path = require('node:path');
const { chromium } = require('playwright');
const { blockLive } = require('./no-live.cjs');

const OUT = process.argv[2] || 'extension-side-panel.png';
const EXT = path.resolve(process.env.EXT || path.join(__dirname, '..', '..', 'extension'));
const TITLE = 'Week 6: How memory works';
const COURSE = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; height: 640px; display: grid; grid-template-columns: 1fr 420px; background: #eef1f4; font: 16px/1.65 Georgia, serif; color: #24292f; overflow: hidden; }
  main { padding: 40px 48px; } h1 { margin: 6px 0 14px; font-size: 30px; line-height: 1.2; } h2 { margin: 22px 0 6px; font-size: 19px; }
  p { margin: 0 0 10px; } .crumb { font: 13px/1.4 system-ui, sans-serif; color: #57606a; } img { display: block; width: 420px; box-shadow: -1px 0 0 rgba(0,0,0,.12); }
</style><main><div class="crumb">Introduction to Psychology &rsaquo; Modules &rsaquo; Week 6</div><h1>${TITLE}</h1>
<p>Memory is not a recording. Each time you recall something, you rebuild it, and that act of rebuilding makes it easier to find again.</p>
<h2>Encoding</h2><p>New information is easier to keep when it connects to something you already know. Asking why a fact is true builds more of those connections than rereading it.</p>
<h2>Retrieval practice</h2><p>Testing yourself strengthens a memory more than reviewing the same notes for the same amount of time. The effort of recalling is what helps.</p>
<h2>Spacing</h2><p>Short sessions spread over days beat one long session, because a little forgetting between them makes each recall count.</p></main>`;

(async () => {
  const context = await chromium.launchPersistentContext('', {
    executablePath: process.env.CHROMIUM || undefined, headless: true, deviceScaleFactor: 2, viewport: { width: 420, height: 700 },
    args: ['--headless=new', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  try {
    await blockLive(context);
    await context.route('https://autostudy-ai.fly.dev/**', route => route.fulfill({ json: { email: 'student@example.edu' } }));
    await context.route('https://xoolkofwihjasrvjpbrs.supabase.co/**', route => route.fulfill({ status: 401, body: '{}' }));
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${new URL(worker.url()).host}/popup.html`);
    await panel.waitForTimeout(500);
    await panel.evaluate(title => {
      document.getElementById('page-title').textContent = title;
      document.getElementById('status-text').textContent = 'Connected as student@example.edu. Ready.';
      document.getElementById('status').removeAttribute('data-tone');
      document.getElementById('connect').hidden = true;
      for (const id of ['make-guide', 'tutor-input']) document.getElementById(id).disabled = false;
    }, TITLE);
    await panel.waitForTimeout(300);
    const shot = (await panel.screenshot()).toString('base64');
    const page = await context.newPage();
    await page.setViewportSize({ width: 1000, height: 640 });
    await page.setContent(`${COURSE}<img alt="" src="data:image/png;base64,${shot}">`);
    await page.waitForTimeout(200);
    await page.screenshot({ path: OUT });
  } finally { await context.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

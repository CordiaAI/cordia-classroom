const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { blockLive } = require('./qa/no-live.cjs');

async function main() {
  const extensionPath = path.join(__dirname, '..', 'extension');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });
  try {
    await blockLive(context);
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    const extensionId = new URL(worker.url()).host;
    const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
    assert.equal(manifest.version, '2.1.7');
    assert.equal(manifest.name, 'Cordia Classroom');
    assert.ok(manifest.description.length < 132, `description is ${manifest.description.length} characters`);
    assert.match(manifest.description, /Cordia Classroom study guide/);
    assert.equal(manifest.action.default_icon['128'], 'icon128.png');
    assert.deepEqual(manifest.host_permissions, ['<all_urls>']);
    assert.equal(manifest.optional_host_permissions, undefined);
    assert.equal(manifest.side_panel.default_path, 'popup.html');
    assert.deepEqual(manifest.commands._execute_action.suggested_key, { default: 'Ctrl+Shift+Y', mac: 'Command+Shift+Y' });
    assert.ok(manifest.permissions.includes('contextMenus'));
    const commands = await worker.evaluate(() => chrome.commands.getAll());
    assert.equal(commands.find(command => command.name === '_execute_action')?.shortcut, 'Ctrl+Shift+Y');
    const workerSource = await worker.evaluate(() => fetch(chrome.runtime.getURL('background.js')).then(response => response.text()));
    assert.match(workerSource, /id: SELECTION_MENU, title: 'Make study guide from selection', contexts: \['selection'\]/);
    assert.match(workerSource, /chrome\.sidePanel\.open\?\.\(\{ windowId: tab\.windowId \}\)/);

    const panel = await context.newPage();
    await panel.setViewportSize({ width: 360, height: 800 });
    await panel.goto(`chrome-extension://${extensionId}/popup.html`);
    assert.equal(await panel.locator('.step').count(), 4);
    assert.equal(await panel.locator('#make-guide').count(), 1);
    assert.equal(await panel.locator('#tutor-form').count(), 1);
    assert.equal(await panel.locator('.wordmark strong').textContent(), 'cordia');
    assert.match(await panel.locator('.wordmark img').getAttribute('src'), /cordia-classroom-logo\.png/);
    assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

    assert.equal(await panel.locator('#make-guide').isDisabled(), true);
    assert.equal(await panel.locator('#tutor-input').isDisabled(), true);
  } finally {
    await context.close();
  }
  console.log('unpacked four-action side panel loaded successfully');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

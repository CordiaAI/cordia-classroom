// Phones (under 768px): styles/phone.css, and where a phone's Tutor button and chats go.
// Browser checks: tests/qa/chats-check.cjs, chat-scope-check.cjs (WIDTH=390), send-queue-check.cjs, cursor-check.cjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(fileURLToPath(import.meta.url), '..', '..');
const read = file => readFileSync(join(web, file), 'utf8');
const phone = read('styles/phone.css');

test('phone.css loads last and never touches a wider screen', () => {
  const styles = [...read('pages/_app.js').matchAll(/import '\.\.\/styles\/([\w-]+\.css)'/g)].map(match => match[1]);
  assert.equal(styles.at(-1), 'phone.css');
  const outside = phone.replace(/\/\*[\s\S]*?\*\//g, '').split(/^\}/m).map(block => block.trim()).filter(Boolean);
  for (const block of outside) assert.match(block, /^@media \(max-width: 767px\)/, block.slice(0, 80));
});

test('the bars and menus keep their frost at Clear glass, and are solid when transparency is reduced', () => {
  for (const surface of ['.c-topbar, .c-tabbar', '.c-menu, .c-search-results']) {
    const rules = [...phone.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(rule => rule[1].includes(surface));
    assert.ok(rules.some(rule => /[^-]backdrop-filter: (blur\(28px\)|var\(--phone-frost-blur\))/.test(rule[2])), `${surface} frost`);
    assert.ok(rules.some(rule => /background: var\(--lg-menu\)/.test(rule[2])), `${surface} solid fallback`);
  }
});

test('a guide\'s bottom bar: finger-sized tabs on their own frost, outside the page, and room under every page for it', () => {
  // A 988 reply comes clear of it (tests/qa/crisis-reply-check.cjs taps its numbers on short phones).
  assert.match(phone, /:has\(\.guide-dock\) :is\(\.crisis-reply, [^)]*\) \{ scroll-margin: [^;}]*var\(--dock-top\)/);
  assert.match(read('components/CrisisReply.js'), /if \(text\) clearOfBar\(reply\.current\)/);
  assert.match(read('lib/clearOfBar.js'), /querySelector\('\.guide-dock'\)\) node\.scrollIntoView/);
  const bar = read('components/GuideTabs.js');
  assert.match(bar, /return dock \? createPortal\(.*\{strip\}<\/>, document\.body\) : strip/);
  assert.match(phone, /\.guide-dock \.c-seg > :is\(a, button\) \{[^}]*min-width: 44px/);
  assert.match(phone, /:is\(\.c-topbar, [^)]*\.guide-dock\) \{\s*background: linear-gradient/);
  assert.match(phone, /:has\(\.guide-dock\) \.app-shell \.main-content \{ padding-bottom: calc\(var\(--dock-top\) \+ 24px\)/);
});

test('the page is hidden behind the top bar and the menu by the background itself, not by a blur', () => {
  assert.match(phone, /--phone-frost-blur: blur\(\d+px\)/);
  assert.match(phone, /\.phone-top-fade \{[^}]*z-index: 89/);
  assert.match(read('components/LegacySidebar.js'), /className="phone-top-fade" aria-hidden="true"><PhoneSky \/>/);
  assert.match(read('components/PhoneMenu.js'), /<PhoneSky \/>/);
  // The same layers as the page's own background (styles/tokens.css).
  const tokens = read('styles/tokens.css');
  for (const name of ['--backdrop-sky', '--backdrop-sky-pos', '--backdrop-sky-opacity', '--backdrop-sky-filter', '--backdrop-sky-transform', '--backdrop-sky-origin', '--backdrop-wash', '--backdrop-field']) {
    assert.ok(tokens.includes(`var(${name}`) && phone.includes(`var(${name}`), name);
  }
});

test('with no tab bar, the Tutor is named on every page and a tap never waits long for it', () => {
  assert.match(phone, /data-shell='new'\] \.c-tutor-bubble-label \{ display: inline; \}/);
  assert.match(read('components/PhoneMenu.js'), /Ask the Tutor/);
  const chats = read('lib/chats.js');
  assert.match(chats, /if \(!await inTime\(store\.load\(\{ fresh: true \}\)\)\) return '\/tutor';/);
  assert.ok(Number(chats.match(/TAP_WAIT_MS = (\d+)/)[1]) <= 1000);
  // A phone picks up the switch as soon as the server answers, not on the next full page load.
  assert.match(read('lib/useNewShell.js'), /useEffect\(\(\) => subscribe\(syncShellAttribute\), \[\]\);/);
});

test('the chat page serves phones: only the switch turned off sends a chat to the Tutor page', () => {
  const home = read('pages/home.js');
  assert.doesNotMatch(home, /shellActive\(/);
  assert.match(home, /phone=\{shell === false\}/);
  assert.match(home, /aria-label="Recent chats"|label="Recent chats"/);
});

test('every way to the full Tutor on a phone goes to the chat page, not /tutor', () => {
  for (const file of ['components/TutorBubble.js', 'components/TutorDrawer.js', 'pages/learn/[guideId].js']) {
    assert.match(read(file), /shellOnPhone\(\)/, file);
    assert.match(read(file), /phoneTutorHref\(/, file);
  }
  assert.match(read('lib/chats.js'), /peekKeptTutorChat\(getUserId\(\)\)/);
});

test('the phone menu never drops a crisis reply the server could not save', () => {
  const menu = read('components/PhoneMenu.js');
  const ask = menu.slice(menu.indexOf('async function askTutor'), menu.indexOf('return (', menu.indexOf('async function askTutor')));
  const kept = ask.slice(ask.indexOf('if (keepsCrisisReply()'), ask.indexOf('} else if'));
  assert.ok(kept.includes('crisisTutorHref()'), 'a kept reply opens where it shows');
  assert.ok(kept.includes('if (loading) return;'), 'a Tutor page still loading keeps it');
  const shown = ask.indexOf('if (unsavedReply())');
  assert.match(menu, /textContent\.includes\(CRISIS_LINE\)/, 'and so does the line that says where to call when nothing can be reached');
  assert.ok(menu.includes("UNSAVED_REPLY = '.cordia-tutor-message:is(.is-crisis, [data-unsaved])'"));
  assert.equal((ask.match(/scrollToReply\(\)/g) || []).length, 3, 'and scrolls into view, also from under Past chats, and when it comes up while the menu looks for a kept one');
  assert.ok(kept.indexOf('await crisisTutorHref()') < kept.indexOf('if (unsavedReply())'), 'it looks again after that wait');
  assert.ok(shown > 0 && shown < ask.indexOf('if (keepsCrisisReply()'), 'an unsaved reply on screen always stays');
  assert.match(menu, /closest\('\[inert\]'\)/, 'the closed Tutor drawer is not on screen');
  assert.match(read('components/TutorMessages.js'), /data-unsaved=\{crisis && message\.local/);
  assert.ok(ask.indexOf('cordia:tutor-new') > ask.indexOf('} else if'), 'a new chat starts only after that check');
  assert.ok(ask.indexOf('cordia:tutor-show-chat') > 0 && ask.indexOf('cordia:tutor-show-chat') < shown, 'Past chats closes first, so a reply under it is back in view');
  assert.match(read('components/AIChatWidget.js'), /addEventListener\('cordia:tutor-show-chat'/);
  assert.match(menu, /onClick=\{askTutor\}/);
});

test("an assignment link keeps its assignment in the phone chat page, through the chat's own address and a reload", async () => {
  const session = new Map();
  globalThis.sessionStorage = { getItem: key => session.get(key) ?? null, setItem: (key, value) => session.set(key, String(value)), removeItem: key => session.delete(key) };
  const { assignmentFromQuery, askFromQuery, keepChatAssignment, chatAssignment, dropChatAssignment } = await import('../lib/chatAssignment.mjs');
  const query = { assignment: 'canvas-123', title: 'Lab report', ask: 'Check my draft' };
  assert.deepEqual(assignmentFromQuery(query), { key: 'canvas-123', title: 'Lab report' });
  assert.equal(askFromQuery(query), 'Check my draft');
  assert.equal(assignmentFromQuery({ assignment: '<script>' }), null);
  assert.equal(assignmentFromQuery({}), null);
  keepChatAssignment('u1', 'chat-1', assignmentFromQuery(query));
  assert.deepEqual(chatAssignment('u1', 'chat-1'), { key: 'canvas-123', title: 'Lab report' });
  assert.equal(chatAssignment('u1', 'chat-2'), null, 'another chat has none');
  assert.equal(chatAssignment('u2', 'chat-1'), null, 'another account has none');
  dropChatAssignment();
  assert.equal(chatAssignment('u1', 'chat-1'), null, 'Clear is remembered');
  delete globalThis.sessionStorage;
});

test('the crisis reply keeps its exact words, and its numbers call and text', async () => {
  const { crisisParts } = await import('../lib/tutorFormat.mjs');
  const { CRISIS_TEXT } = await import('../lib/tutorCrisis.mjs');
  const parts = crisisParts(CRISIS_TEXT);
  assert.equal(parts.map(part => part.text).join(''), CRISIS_TEXT);
  assert.deepEqual(parts.filter(part => part.href).map(part => [part.text, part.href]), [['call', 'tel:988'], ['text 988', 'sms:988'], ['call 911', 'tel:911']]);
  assert.deepEqual(crisisParts('Another reply.'), [{ text: 'Another reply.' }]);
});

test('the crisis links use the accent made for text and hold 4.5:1 over any photo', async () => {
  const { contrast, over, deriveAccent, parseHex } = await import('../lib/accentMath.mjs');
  const classroom = read('styles/classroom.css');
  assert.match(classroom, /\.tutor-crisis-link \{[^}]*color: color-mix\(in srgb, var\(--olive-ink\) 75%, var\(--ink\)\)/);
  // Saved and standing replies, in every place a Tutor message shows: no place is named, so none is left out.
  const messages = read('components/TutorMessages.js');
  assert.match(messages, /<div data-crisis=\{crisis \? 'true' : undefined\}[^>]*cordia-tutor-message/);
  assert.match(messages, /className="cordia-tutor-message ai is-crisis"/);
  const light = ":root[data-bg='own']:not([data-theme='dark'])";
  const both = '.cordia-tutor-message.ai:is([data-crisis], .is-crisis)';
  assert.ok(classroom.includes(`\n${light} ${both} { background: var(--glass-sheen), var(--crisis-pane);`));
  assert.ok(classroom.includes(`  ${light} .chat-home-thread ${both} { padding: 16px 20px 16px 60px;`));
  const [, alpha] = classroom.match(/--crisis-pane: color-mix\(in srgb, var\(--glass-solid\) max\((\d+)%/);
  const [, solid] = read('styles/tokens.css').match(/--glass-solid: (#[0-9A-F]{6});/i); // light, the first one
  const pane = over(parseHex(solid), alpha / 100, [0, 0, 0]);
  for (const pick of ['#536149', '#FFD400', '#FF8FB1', '#2F6FED', '#FFFFFF']) for (const ink of ['ink', 'clearInk']) assert.ok(contrast(deriveAccent(pick).light[ink], pane) >= 4.5, `${pick} ${ink}`);
  assert.ok(contrast([83, 97, 73], pane) >= 4.5);
});

test('phones: a sideways swipe on a flashcard belongs to the card, on its scrolling faces too', () => {
  const study = readFileSync(new URL('../styles/study.css', import.meta.url), 'utf8');
  assert.match(study, /\.fc-top :is\(\.fc-card, \.fc-face\) \{ touch-action: pan-y; \}/);
});

test('phones: Practice keeps its tools above the guide bar, and a drawing from a taller board keeps its shape', () => {
  const phone = readFileSync(new URL('../styles/phone.css', import.meta.url), 'utf8');
  assert.match(phone, /\.is-floating > \.practice-toolbar \{ position: sticky;[^}]*bottom: calc\(var\(--dock-bottom\) \+ var\(--dock-h\) \+ 8px\)/);
  assert.match(phone, /\.practice-problem-panel \{[^}]*overflow: clip;/, 'overflow: hidden would stop the tools from sticking');
  const practice = readFileSync(new URL('../components/PracticeWorkspace.js', import.meta.url), 'utf8');
  assert.match(practice, /baseInk\.current !== null && tall > rect\.height \* 0\.8 && tall \* baseInk\.current <= rect\.height \? tall : rect\.height/);
});

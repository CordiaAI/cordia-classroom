// Hotfix C2 item a (extension 2.1.7): a page-read failure must never block a Tutor message. The side panel's popup.js runs
// in a vm with a stub DOM and a fake chrome.runtime; the "background" answers each action the way the test says.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'extension', 'popup.js'), 'utf8');
const CRISIS_REPLY = "I'm really glad you told me, and I'm sorry you're hurting. Please call or text 988.";

function element() {
  const handlers = {};
  const node = {
    handlers, dataset: {}, style: {}, value: '', disabled: false, hidden: false, textContent: '', href: '',
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener: (type, handler) => { (handlers[type] ||= []).push(handler); },
    focus() {}, querySelectorAll: () => [], querySelector: () => element(), appendChild() {}, setAttribute() {},
  };
  return node;
}

// background: action -> response (or a function of the message). Everything else answers { success: false }.
async function panel(background) {
  const elements = new Map();
  const sent = [];
  const added = [];
  const doc = {
    hidden: false,
    getElementById: id => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); },
    querySelector: () => element(), querySelectorAll: () => [], addEventListener() {},
  };
  const chrome = {
    runtime: {
      lastError: undefined,
      sendMessage(message, callback) {
        sent.push(message);
        const answer = background[message.action];
        const response = typeof answer === 'function' ? answer(message) : answer;
        Promise.resolve(response === undefined ? { success: false, error: `no ${message.action}` } : response).then(callback);
      },
    },
    storage: { local: { get: (_keys, done) => done({}) }, session: { get: async () => ({}), remove: async () => {} }, onChanged: { addListener() {} } },
    tabs: { query: (_q, done) => done([{ title: 'A tab' }]), create() {}, onActivated: { addListener() {} }, onUpdated: { addListener() {} } },
  };
  const tutorChat = {
    history: () => [], add: (role, text, options) => added.push({ role, text, options }), thinking: () => () => {},
    contextFull() { added.push({ role: 'assistant', text: 'context full' }); },
  };
  const context = vm.createContext({
    document: doc, chrome, console, crypto: globalThis.crypto, Date, Promise, setTimeout, clearTimeout,
    window: { CordiaTutorChat: { createChat: () => tutorChat }, addEventListener() {} },
  });
  for (const file of ['examGuard.js', 'exam-note.js']) { // the panel's quiz and exam page check
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'extension', file), 'utf8'), context, { filename: file });
  }
  Object.assign(context.window, { CordiaExamGuard: context.CordiaExamGuard, CordiaExamNote: context.window.CordiaExamNote });
  vm.runInContext(SOURCE, context, { filename: 'popup.js' });
  await new Promise(resolve => setTimeout(resolve, 20)); // initAuth and the plan call settle
  const ask = async question => {
    elements.get('tutor-input').value = question;
    elements.get('tutor-send').disabled = false;
    await elements.get('tutor-form').handlers.submit[0]({ preventDefault() {} });
  };
  return { sent, added, ask, elements, askMessages: () => sent.filter(message => message.action === 'askTutor') };
}

const SIGNED_IN = { validateClassroomAuth: { authenticated: true, userEmail: 's@example.edu' }, billingStatus: { success: true, features: {} } };
const ANSWER = { success: true, answer: 'A cell is the unit of life.' };

test('a page that cannot be read at all still sends the question with no page (new tab, chrome:// page)', async () => {
  const p = await panel({ ...SIGNED_IN, captureScreen: { success: false }, scrapePage: { success: false, error: 'Cannot access a chrome:// URL' }, askTutor: ANSWER });
  await p.ask("i'm suicidal");
  assert.equal(p.askMessages().length, 1, 'the message reached POST /chat (the askTutor action)');
  const sent = p.askMessages()[0];
  assert.equal(sent.question, "i'm suicidal");
  assert.equal(sent.content, '', 'no page context');
  assert.equal(sent.contextUrl, '');
  assert.equal(p.added.at(-1).text, ANSWER.answer, 'and the answer shows, with no error before it');
  assert.ok(!p.added.some(item => /could not read|No educational/i.test(item.text)), 'the student sees no page error');
});

test('a page with no text (nothing found worth studying) still sends', async () => {
  const p = await panel({ ...SIGNED_IN, captureScreen: { success: true, image: 'data:image/png;base64,AAAA' }, scrapePage: { success: true, text: '', title: 'Blank', url: 'https://example.edu/blank' },
    extractEducationalContent: { success: true, sections: [] }, askTutor: ANSWER });
  await p.ask('what is a cell');
  assert.equal(p.askMessages().length, 1);
  assert.equal(p.askMessages()[0].content, '');
  assert.equal(p.askMessages()[0].contextUrl, '', 'a page that gave nothing is not named');
});

test('an ingest that fails (limit or server error) still sends', async () => {
  for (const failure of [{ success: false, error: 'Too many requests', limit: undefined }, { success: false, error: 'This page needs a plan', status: 402 }]) {
    const p = await panel({ ...SIGNED_IN, captureScreen: { success: true, image: 'x' }, scrapePage: { success: true, text: 'Cells are units of life. '.repeat(30), title: 'Bio', url: 'https://example.edu/bio' },
      extractEducationalContent: failure, askTutor: { success: true, answer: CRISIS_REPLY } });
    await p.ask("i'm suicidal");
    assert.equal(p.askMessages().length, 1, JSON.stringify(failure));
    assert.equal(p.askMessages()[0].content, '');
    assert.equal(p.added.at(-1).text, CRISIS_REPLY);
  }
});

test('a page that reads fine behaves as before: the page goes with the question', async () => {
  const sections = [{ heading: 'Cells', text: 'A cell is the unit of life.' }];
  const p = await panel({ ...SIGNED_IN, captureScreen: { success: true, image: 'x' }, scrapePage: { success: true, text: 'A cell is the unit of life. '.repeat(20), title: 'Bio 101', url: 'https://example.edu/bio' },
    extractEducationalContent: { success: true, sections }, askTutor: ANSWER });
  await p.ask('what is a cell');
  const sent = p.askMessages()[0];
  assert.equal(sent.content, 'Cells\nA cell is the unit of life.');
  assert.equal(sent.contextTitle, 'Bio 101');
  assert.equal(sent.contextUrl, 'https://example.edu/bio');
  // The second question reuses the page and reads nothing again.
  await p.ask('and a nucleus?');
  assert.equal(p.sent.filter(message => message.action === 'extractEducationalContent').length, 1);
  assert.equal(p.askMessages()[1].content, 'Cells\nA cell is the unit of life.');
});

test('the Tutor itself failing still shows its own error, as before', async () => {
  const p = await panel({ ...SIGNED_IN, captureScreen: { success: false }, scrapePage: { success: false }, askTutor: { success: false, error: 'Cordia Tutor could not answer that question.' } });
  await p.ask('what is a cell');
  assert.equal(p.askMessages().length, 1);
  assert.equal(p.added.at(-1).text, 'Cordia Tutor could not answer that question.');
});

test('the manifest is the 2.1.7 release', () => {
  assert.equal(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extension', 'manifest.json'), 'utf8')).version, '2.1.7');
});

// EX1 (H2): a question typed in a new tab has no page, and the server answers it as a general question. The extension sends it
// as it is: the question, empty content, no skill, so the server (not the extension) decides it is a general answer.
test('EX1: a general question from a new tab goes to POST /chat with the question, empty content and no skill', async () => {
  const p = await panel({ ...SIGNED_IN, captureScreen: { success: false }, scrapePage: { success: false, error: 'Cannot access a chrome:// URL' }, askTutor: ANSWER });
  await p.ask('What is a good way to study for a biology exam?');
  const sent = p.askMessages();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].question, 'What is a good way to study for a biology exam?');
  assert.equal(sent[0].content, '');
  assert.equal(sent[0].skill, undefined, 'the panel names no skill');
  const background = fs.readFileSync(path.join(__dirname, '..', 'extension', 'background.js'), 'utf8');
  const body = background.slice(background.indexOf('async function askTutor'), background.indexOf('async function saveStudyGuide'));
  assert.match(body, /content: message\.content,/, 'the background passes the (possibly empty) content through');
  assert.doesNotMatch(body, /skill/, 'and adds no skill');
  assert.doesNotMatch(body, /if \(!message\.content/, 'and never refuses an empty page');
});

// Out of guides: the sheet opens before anything is captured, and says what is true for the student's own plan.
async function outOfGuides(plan, limit) {
  const p = await panel({ ...SIGNED_IN, billingStatus: { success: true, plan, resets_at: '2027-02-01T00:00:00+00:00', features: { guide: { used: limit, limit, remaining: 0 } } } });
  await p.elements.get('make-guide').handlers.click[0]();
  assert.ok(!p.sent.some(message => message.action === 'captureScreen'), 'nothing is captured');
  return { button: p.elements.get('make-guide').textContent, title: p.elements.get('upgrade-title').textContent, body: p.elements.get('upgrade-body').textContent };
}

test('a paid student out of guides sees their own limit, never the Free plan message', async () => {
  const { button, title, body } = await outOfGuides('classroom_plus', 15);
  assert.equal(button, 'No guides left this month');
  assert.doesNotMatch(title, /free/i);
  assert.match(body, /all 15 study guides this month\. It resets Feb 1\./, 'midnight UTC on the 1st is the 1st in every time zone');
});

test('a Free student out of guides sees the Free limit and the plans', async () => {
  const { button, title, body } = await outOfGuides('free', 3);
  assert.equal(button, 'Upgrade to Pro to make more guides');
  assert.match(title, /3 free study guides/);
  assert.match(body, /15 study guides and 300 Cordia Tutor replies.*100 and 1,000.*resets Feb 1\./);
});

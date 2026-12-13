// The Tutor's tools and grounding (feedback F6b) against a local build, mocked API:
//  - a build says what it is making in one line, shown while it builds and as the reply's first line;
//  - a study plan's "Build the Learn set" sends its tool, so it never depends on the model;
//  - the Tutor never builds on its own (review round 3, option b): a request for a set is offered as one button naming
//    the tool and the material, which sends the tool with that material; with nothing selected, a line and no button;
//  - a general answer comes back at once, and the "unchecked" line lands under it after the check, only when the
//    check found claims; the "General knowledge" label shows only when the check found claims or did not run (round 15).
// Light and dark at 1440 x 900 and 390 x 844.   BASE=http://localhost:3128 SHOTS=/tmp/shots node tests/qa/tutor-tools-check.cjs
const fs = require('fs');
const path = require('path');
const { chromium } = require(path.join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');

const BASE = process.env.BASE || 'http://localhost:3128';
const SHOTS = process.env.SHOTS || '';
// The longest line the backend sends (routers/chat.confirm_line: a 60-character material title, cut between words).
const CONFIRM = 'Making practice problems from Week 7 lecture notes on the cardiovascular system, heart… Starting now.';
// A guide selected in the chat (Jude, F6b round 3): Cell Biology Basics has its questions, so Learn opens on it at
// once in T6's pane; Pledge Test is offered as one button that makes flashcards, then opens them after the press.
const READY = 'a0000000-0000-4000-8000-000000000002';
const NOTES_ONLY = 'a0000000-0000-4000-8000-000000000001';
const MADE = 'a0000000-0000-4000-8000-000000000011';
const FLASH_OFFER = 'Make flashcards from Pledge Test';
const QUIZ_OFFER = 'Make a quiz from Cell Biology Basics';
const NOTE_PRACTICE = 'Make practice problems from Lecture notes';
const NOTE_SET = 'a0000000-0000-4000-8000-000000000013';
const PAIRS = 'a0000000-0000-4000-8000-000000000003';  // Nursing Pharmacology: question-and-answer pairs
const PRACTICE_OFFER = 'Make practice problems from Cell Biology Basics';
// A material name long enough to need two lines on a phone (backend cuts it at 60 characters).
const LONG = 'Week 7 lecture notes on the cardiovascular system, heart…';
// The Tutor's offer (routers/chat.tool_reply) for the mock's note, and the line when nothing is selected.
const OFFER = 'Make a Learn set from Lecture notes';
const PICK = "Pick a guide in the picker above, and I'll make a Learn set from it.";
const GENERAL = { type: 'general', title: 'General knowledge, not your study material' };
const results = [];
const expect = (condition, message) => { if (!condition) throw new Error(message); };
async function check(name, fn) {
  try { await fn(); results.push(true); console.log(`ok   ${name}`); }
  catch (error) { results.push(false); console.log(`FAIL ${name}\n     ${String(error.message || error).split('\n').slice(0, 3).join(' | ').slice(0, 500)}`); }
}

// TU2: the Tutor asks a choice question (routers/chat._choice), and an off-topic ask in a class chat gets one short
// answer and "Continue in a new chat" (TurnTools.tool_offer_new_chat).
const CHOICES = ['Cell respiration', 'Photosynthesis'];
const OFF_TOPIC = "what's the best pizza topping?";
function reply(body) {
  if (/which unit should we review/i.test(body.question)) {
    return { action: 'ask_choice', answer: 'Which one should we start with?',
      study_plan: { guide: null, test_date: null, exam: null, actions: CHOICES.map(label => ({ kind: 'choice', label, prompt: label })) } };
  }
  // TU2 round 2: a named Yes or No question; its Yes carries a token, and the press sends it (backend _run_confirmed).
  if (/open my calendar maybe/i.test(body.question)) {
    return { action: 'confirm_action', answer: 'Open Calendar?', study_plan: { guide: null, test_date: null, exam: null, actions: [
      { kind: 'do', label: 'Yes, open Calendar', prompt: 'Yes, open Calendar', token: 'tok-cal-1', tool: 'open_page', arguments: { page: 'calendar' } },
      { kind: 'choice', label: 'No', prompt: "No, don't" }] } };
  }
  if (body.confirm === 'tok-cal-1') return { action: 'navigate', answer: 'Opening Calendar.', link: { href: '/calendar', label: 'Calendar' } };
  if (CHOICES.includes(body.question)) return { answer: `Let's start with ${body.question}.`, source: GENERAL };
  if (body.question === OFF_TOPIC) {
    return { action: 'offer_new_chat', answer: 'Plenty of people swear by pepperoni.', source: GENERAL,
      study_plan: { guide: null, test_date: null, exam: null,
        actions: [{ kind: 'link', label: 'Continue in a new chat', href: `/tutor?ask=${encodeURIComponent(OFF_TOPIC).replace(/'/g, '%27')}&general=1` }] } };
  }
  if (/night watch/i.test(body.question)) return { answer: 'Rembrandt painted it in 1642 for a civic guard company.', source: GENERAL };
  if (/how do flashcards/i.test(body.question)) return { answer: 'Flashcards make you pull the answer from memory, which strengthens it.', source: GENERAL };
  if (!body.tool && /practice problems/i.test(body.question)) {
    return { action: 'created_guide', answer: `${CONFIRM}\n\nCreated Cardiac: Heart Failure — Practice Problems in the same class.`,
      guide: { id: 'a0000000-0000-4000-8000-000000000009', title: 'Cardiac: Heart Failure — Practice Problems', folder_id: null } };
  }
  if (/flashcards on mitochondria/i.test(body.question)) {
    return { action: 'offer_tool', answer: 'I can do that. Press the button to start.', source: { type: 'smartnote', id: 'n1', title: 'Lecture notes' },
      study_plan: { guide: null, test_date: null, exam: null,
        actions: [{ kind: 'build', label: OFFER, prompt: OFFER, tool: 'build_guide', material: { key: 'note', id: 'n1', title: 'Lecture notes', hash: 'h-note-n1' } }] } };
  }
  if (/flashcards on the baroque/i.test(body.question)) return { action: 'needs_material', answer: PICK };
  // Round 4 part 2: practice from a note (one press: the guide and its board's set together); flashcards from a guide's
  // pairs (open at once); a notes-only guide's flashcards (one button, built on that guide); an old button's press.
  if (!body.tool && /practice set from my lecture notes/i.test(body.question)) {
    return { action: 'offer_tool', answer: 'I can do that. Press the button to start.', source: { type: 'smartnote', id: 'n1', title: 'Lecture notes' },
      study_plan: { guide: null, test_date: null, exam: null, actions: [{ kind: 'build', label: NOTE_PRACTICE, prompt: NOTE_PRACTICE, tool: 'practice',
        material: { key: 'note', id: 'n1', title: 'Lecture notes', hash: 'h-note-n1' } }] } };
  }
  if (body.tool === 'practice' && body.note_id === 'n1' && body.material_hash === 'h-note-n1') {
    return { action: 'navigate', answer: 'Making practice problems from Lecture notes. Starting now.\n\nOpening Practice for Lecture notes — Practice Problems.',
      link: { href: `/practice/${NOTE_SET}`, label: 'Lecture notes — Practice Problems' },
      pane: { tool: 'practice', guide_id: NOTE_SET, title: 'Lecture notes — Practice Problems', class_id: null },
      guide: { id: NOTE_SET, title: 'Lecture notes — Practice Problems', folder_id: null } };
  }
  if (!body.tool && /flashcards for nursing pharmacology/i.test(body.question)) {
    return { action: 'navigate', answer: 'Opening Flashcards for Nursing Pharmacology.',
      link: { href: `/flashcards/study?guideId=${PAIRS}`, label: 'Nursing Pharmacology' },
      pane: { tool: 'flashcards', guide_id: PAIRS, title: 'Nursing Pharmacology', class_id: null },
      guide: { id: PAIRS, title: 'Nursing Pharmacology', folder_id: null } };
  }
  // Round 4 part 3: Learn or Quiz on a notes-only guide: one button; the press builds onto that same guide.
  if (!body.tool && /(learn|quiz) on pledge test/i.test(body.question)) {
    const opened = /quiz/i.test(body.question) ? 'quiz' : 'learn';
    const label = opened === 'quiz' ? 'Make a quiz from Pledge Test' : 'Make a Learn set from Pledge Test';
    return { action: 'offer_tool', answer: 'I can do that. Press the button to start.', source: { type: 'study_guide', id: NOTES_ONLY, title: 'Pledge Test' },
      study_plan: { guide: null, test_date: null, exam: null, actions: [{ kind: 'build', label, prompt: label, tool: 'build_guide', open: opened,
        material: { key: 'guide', id: NOTES_ONLY, title: 'Pledge Test', hash: 'h-guide-pledge' } }] } };
  }
  if (body.tool === 'build_guide' && body.guide_id === NOTES_ONLY && ['learn', 'quiz'].includes(body.open_tool)) {
    const learn = body.open_tool === 'learn';
    return { action: 'navigate', answer: `Making ${learn ? 'a Learn set' : 'a quiz'} from Pledge Test. Starting now.\n\nOpening ${learn ? 'Learn' : 'Quiz'} for Pledge Test.`,
      link: { href: learn ? `/learn/${NOTES_ONLY}?checkin=1` : `/quiz/${NOTES_ONLY}`, label: learn ? 'Learn for Pledge Test' : 'Pledge Test' },
      pane: { tool: body.open_tool, guide_id: NOTES_ONLY, title: 'Pledge Test', class_id: 'f0000000-0000-4000-8000-000000000001' },
      guide: { id: NOTES_ONLY, title: 'Pledge Test', folder_id: 'f0000000-0000-4000-8000-000000000001' } };
  }
  if (body.tool && !body.material_hash) {
    return { action: 'offer_tool', answer: 'That button is from an earlier chat, so I made nothing. I can do that. Press the button to start.',
      study_plan: { guide: null, test_date: null, exam: null, actions: [{ kind: 'build', label: OFFER, prompt: OFFER, tool: 'build_guide',
        material: { key: 'note', id: 'n1', title: 'Lecture notes', hash: 'h-note-n1' } }] } };
  }
  // H1: an offer for an attached file names it exactly (backend routers/chat._picked).
  if (!body.tool && /learn set from this file/i.test(body.question) && body.context_title) {
    const label = `Make a Learn set from ${body.context_title}`;
    return { action: 'offer_tool', answer: 'I can do that. Press the button to start.', source: { type: 'file', title: body.context_title },
      study_plan: { guide: null, test_date: null, exam: null, actions: [{ kind: 'build', label, prompt: label, tool: 'build_guide',
        material: { key: 'attachment', id: null, title: body.context_title, hash: `h-file-${body.context_title}` } }] } };
  }
  // M2 and M3: a guide with its questions but no saved quiz, and no practice set: one button; the press makes them on
  // that same guide and opens the tool on it.
  if (!body.tool && /quiz me on cell biology|practice set on cell biology/i.test(body.question)) {
    const quiz = /quiz/i.test(body.question);
    const label = quiz ? QUIZ_OFFER : PRACTICE_OFFER;
    return { action: 'offer_tool', answer: 'I can do that. Press the button to start.', source: { type: 'study_guide', id: READY, title: 'Cell Biology Basics' },
      study_plan: { guide: null, test_date: null, exam: null, actions: [{ kind: 'build', label, prompt: label, tool: quiz ? 'build_guide' : 'practice',
        ...(quiz ? { open: 'quiz' } : {}), material: { key: 'guide', id: READY, title: 'Cell Biology Basics', hash: 'h-guide-cells' } }] } };
  }
  if (body.tool && body.guide_id === READY) {
    const tool = body.tool === 'practice' ? 'practice' : body.open_tool;
    const name = tool === 'practice' ? 'Practice' : 'Quiz';
    return { action: 'navigate', answer: `Making ${tool === 'practice' ? 'practice problems' : 'a quiz'} from Cell Biology Basics. Starting now.\n\nOpening ${name} for Cell Biology Basics.`,
      link: { href: tool === 'practice' ? `/practice/${READY}` : `/quiz/${READY}`, label: 'Cell Biology Basics' },
      pane: { tool, guide_id: READY, title: 'Cell Biology Basics', class_id: null }, guide: { id: READY, title: 'Cell Biology Basics', folder_id: null } };
  }
  if (body.tool && body.context_title) {
    return { action: 'created_guide', answer: `Making a Learn set from ${body.context_title}. Starting now.\n\nCreated.`,
      guide: { id: 'a0000000-0000-4000-8000-000000000012', title: `${body.context_title} — Study Guide`, folder_id: null } };
  }
  if (/set up learn for this/i.test(body.question)) {
    return { action: 'navigate', answer: 'Opening Learn for Cell Biology Basics. It starts with a short check-in quiz.',
      link: { href: `/learn/${READY}?checkin=1`, label: 'Learn for Cell Biology Basics' },
      pane: { tool: 'learn', guide_id: READY, title: 'Cell Biology Basics', class_id: null },
      guide: { id: READY, title: 'Cell Biology Basics', folder_id: null } };
  }
  if (/flashcards for pledge/i.test(body.question)) {
    return { action: 'offer_tool', answer: 'I can do that. Press the button to start.', source: { type: 'study_guide', id: NOTES_ONLY, title: 'Pledge Test' },
      study_plan: { guide: null, test_date: null, exam: null, actions: [{ kind: 'build', label: FLASH_OFFER, prompt: FLASH_OFFER, tool: 'build_guide',
        open: 'flashcards', material: { key: 'guide', id: NOTES_ONLY, title: 'Pledge Test', hash: 'h-guide-pledge' } }] } };
  }
  if (body.tool === 'build_guide' && body.open_tool === 'flashcards') {
    return { action: 'navigate', answer: 'Making flashcards from Pledge Test. Starting now.\n\nOpening Flashcards for Pledge Test — Study Guide.',
      link: { href: `/flashcards/study?guideId=${MADE}`, label: 'Pledge Test — Study Guide' },
      pane: { tool: 'flashcards', guide_id: MADE, title: 'Pledge Test — Study Guide', class_id: null },
      guide: { id: MADE, title: 'Pledge Test — Study Guide', folder_id: null } };
  }
  // The press (routers/chat._run_tool): the confirm line, then the set it made.
  if (body.tool === 'build_guide' && body.note_id) {
    return { action: 'created_guide', answer: 'Making a Learn set from Lecture notes. Starting now.\n\nCreated Lecture notes — Study Guide in Study Guides.',
      guide: { id: 'a0000000-0000-4000-8000-000000000010', title: 'Lecture notes — Study Guide', folder_id: null } };
  }
  if (/studying for my/i.test(body.question)) {
    return { action: 'study_plan', answer: "Let's get you ready for your test. I'll turn Lecture notes into a Learn set first, then you can start a short check-in quiz.",
      study_plan: { guide: null, test_date: null, exam: null, actions: [{ kind: 'build', label: 'Build the Learn set', prompt: 'Build the Learn set', tool: 'build_guide',
        material: { key: 'note', id: 'n1', title: 'Lecture notes', hash: 'h-note-n1' } }] } };
  }
  return { answer: 'Making a Learn set from Lecture notes. Starting now.\n\nCreated Lecture notes — Study Guide in Study Guides.', action: 'created_guide' };
}

async function session(browser, { width = 1440, height = 900, theme = 'light', setup = () => {} } = {}) {
  const context = await browser.newContext({ viewport: { width, height } });
  const state = createState(true);
  state.statusLines = [];
  state.chatReply = reply;
  state.newShell = true;  // the chat-first shell, as a signed-in student sees it (a production build asks the server)
  setup(state);
  await install(context, state);
  // An attached file is read by the backend (/extract-file-text): here its text names the file.
  await context.route(/\/extract-file-text$/, route => {
    const name = ((route.request().postDataBuffer()?.toString() || '').match(/filename="([^"]+)"/) || [])[1] || 'file';
    route.fulfill({ json: { text: `Contents of ${name}. `.repeat(10) } });
  });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(BASE + '/login');
  await page.evaluate(([token, user, mode]) => {
    localStorage.setItem('authToken', token); localStorage.setItem('userId', user); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('theme', mode);
  }, [TOKEN, USER, theme]);
  return { context, page, state, problems };
}

async function ask(page, text) {
  await page.goto(BASE + '/home');
  await page.waitForSelector('.chat-home textarea');
  await page.waitForTimeout(900);
  await page.fill('.chat-home textarea', text);
  await page.keyboard.press('Enter');
}
const shot = (page, name) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) : null);
const noSideScroll = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--headless=new'] });
  const sizes = [['desktop', 1440, 900], ['phone', 390, 844]];

  for (const theme of ['light', 'dark']) {
    for (const [size, width, height] of sizes) {
      await check(`${theme} ${size}: the confirm line shows while it builds, then leads the reply`, async () => {
        const { page, context, problems } = await session(browser, { width, height, theme, setup: s => { s.chatDelay = 5000; s.steps = ms => (ms > 300 ? [CONFIRM] : []); } });
        await ask(page, 'I need practice problems on heart failure, digoxin and diuretics');
        await page.waitForFunction(text => [...document.querySelectorAll('.tutor-thinking .tutor-line:not(.is-out)')].some(item => item.textContent === text), CONFIRM, { timeout: 6000 });
        await page.waitForTimeout(700);  // past the line's own fade in
        // Shown whole at every width, "Starting now." included (never cut to two lines), and the row stays put.
        const whole = () => page.$$eval('.tutor-thinking .tutor-line:not(.is-out)', items => items.map(item => ({
          text: item.textContent, cut: item.scrollHeight > item.clientHeight + 1, row: Math.round(item.parentElement.getBoundingClientRect().height),
        })).find(item => item.text.endsWith('Starting now.')));
        const seen = await whole();
        expect(seen && !seen.cut, `the confirm line is cut off: ${JSON.stringify(seen)}`);
        await page.waitForTimeout(1200);
        const later = await whole();
        expect(!later || later.row === seen.row, `the row moved: ${seen.row}px then ${later && later.row}px`);
        await shot(page, `${theme}-${size}-1-building`);
        await page.waitForSelector('.tutor-thinking', { state: 'detached', timeout: 8000 });
        const first = await page.$$eval('.cordia-tutor-message.ai .cordia-tutor-answer p', items => items[items.length - 2]?.textContent);
        expect(first === CONFIRM, `first line of the reply: ${first}`);
        // T6: the set made is a tool card in the chat (or, without the pane, the reply's guide link).
        expect(await page.locator('.tool-card, .cordia-tutor-guide-link', { hasText: 'Practice Problems' }).count() === 1, 'the set opens from the reply');
        expect(await noSideScroll(page), 'no sideways scroll');
        await shot(page, `${theme}-${size}-2-built`);
        expect(problems.length === 0, `page errors ${problems}`);
        await context.close();
      });

      await check(`${theme} ${size}: a request for a set is one button naming the tool and the material; pressing it sends both`, async () => {
        const { page, context, state, problems } = await session(browser, { width, height, theme });
        await ask(page, 'make flashcards on mitochondria');
        const button = page.locator('.plan-btn', { hasText: OFFER });
        await button.waitFor({ timeout: 8000 });
        expect(await page.locator('.cordia-tutor-message.ai .plan-btn').count() === 1, 'one button');
        expect(state.chatBodies.length === 1 && !state.chatBodies[0].tool, 'the typed request named no tool and built nothing');
        // The existing button style (design tokens), a real button the keyboard reaches, inside the screen at 390px.
        const look = await button.evaluate(node => {
          const box = node.getBoundingClientRect();
          return { tag: node.tagName, cls: node.className, tab: node.tabIndex, right: box.right, height: box.height, width: window.innerWidth };
        });
        expect(look.tag === 'BUTTON' && /\bc-btn\b/.test(look.cls) && /c-btn--(primary|secondary)/.test(look.cls) && look.tab >= 0, `button: ${JSON.stringify(look)}`);
        expect(look.right <= look.width, `the button runs off the screen: ${JSON.stringify(look)}`);
        if (width < 768) expect(look.height >= 44, `tap target ${look.height}px`);
        expect(await noSideScroll(page), 'no sideways scroll');
        await shot(page, `${theme}-${size}-0-offer`);
        // Pressed from the keyboard; it stays disabled while the build runs.
        state.chatDelay = 2500;
        await button.focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('.tutor-thinking'), null, { timeout: 4000 });
        expect(await button.isDisabled(), 'the button is disabled while the build runs');
        await page.waitForFunction(() => document.body.textContent.includes('Making a Learn set from Lecture notes'), null, { timeout: 8000 });
        const sent = state.chatBodies.at(-1);
        expect(state.chatBodies.length === 2, `one press, one build request (${state.chatBodies.length})`);
        expect(sent.question === OFFER && sent.tool === 'build_guide' && sent.note_id === 'n1' && !sent.guide_id && sent.material_hash === 'h-note-n1',
          `sent ${JSON.stringify({ question: sent.question, tool: sent.tool, note_id: sent.note_id, guide_id: sent.guide_id, hash: sent.material_hash })}`);
        expect(problems.length === 0, `page errors ${problems}`);
        await context.close();
      });

      await check(`${theme} ${size}: TU2 a choice question is plain buttons; pressing one sends its label as the reply, with no tool`, async () => {
        const { page, context, state, problems } = await session(browser, { width, height, theme });
        await ask(page, 'which unit should we review?');
        const first = page.locator('.plan-btn', { hasText: CHOICES[1] });
        await first.waitFor({ timeout: 8000 });
        expect(await page.locator('.cordia-tutor-message.ai .plan-btn').count() === 2, 'two choices');
        const look = await first.evaluate(node => ({ tag: node.tagName, cls: node.className, right: node.getBoundingClientRect().right, height: node.getBoundingClientRect().height, width: window.innerWidth }));
        expect(look.tag === 'BUTTON' && /\bc-btn\b/.test(look.cls) && look.right <= look.width, `button: ${JSON.stringify(look)}`);
        if (width < 768) expect(look.height >= 44, `tap target ${look.height}px`);
        await shot(page, `${theme}-${size}-tu2-choice`);
        await first.click();
        await page.waitForFunction(text => document.body.textContent.includes(text), `Let's start with ${CHOICES[1]}.`, { timeout: 8000 });
        const sent = state.chatBodies.at(-1);
        expect(state.chatBodies.length === 2 && sent.question === CHOICES[1] && !sent.tool && !sent.material_hash,
          `sent ${JSON.stringify({ count: state.chatBodies.length, question: sent.question, tool: sent.tool })}`);
        expect(await noSideScroll(page), 'no sideways scroll');
        expect(problems.length === 0, `page errors ${problems}`);
        await context.close();
      });

      await check(`${theme} ${size}: TU2 round 2: a named question's Yes sends its token with its label, and nothing else does`, async () => {
        const { page, context, state, problems } = await session(browser, { width, height, theme });
        await ask(page, 'open my calendar maybe');
        const yes = page.locator('.plan-btn', { hasText: 'Yes, open Calendar' });
        await yes.waitFor({ timeout: 8000 });
        expect(state.chatBodies.length === 1 && !state.chatBodies[0].confirm, 'the typed message sent no token');
        await yes.click();
        await page.waitForTimeout(1500);
        const sent = state.chatBodies.at(-1);
        expect(state.chatBodies.length === 2 && sent.question === 'Yes, open Calendar' && sent.confirm === 'tok-cal-1' && !sent.tool,
          `sent ${JSON.stringify({ count: state.chatBodies.length, question: sent.question, confirm: sent.confirm })}`);
        expect(problems.length === 0, `page errors ${problems}`);
        await context.close();
      });

      await check(`${theme} ${size}: TU2 off topic in a class chat: one short answer, and Continue in a new chat carries the message over`, async () => {
        const { page, context, state, problems } = await session(browser, { width, height, theme });
        await ask(page, OFF_TOPIC);
        const link = page.locator('.plan-btn', { hasText: 'Continue in a new chat' });
        await link.waitFor({ timeout: 8000 });
        expect(await link.evaluate(node => node.tagName) === 'A', 'a link inside the app');
        await shot(page, `${theme}-${size}-tu2-new-chat`);
        await link.click();
        await page.waitForURL(url => url.pathname === '/tutor', { timeout: 8000 });
        await page.waitForFunction(text => [...document.querySelectorAll('textarea')].some(box => box.value === text), OFF_TOPIC, { timeout: 8000 });
        // Review L8: a clean General chat: sent from there, the message names no guide or note.
        const sentBefore = state.chatBodies.length;
        await page.waitForTimeout(900);
        await page.locator('textarea').first().press('Enter');
        await page.waitForTimeout(1500);
        const carried = state.chatBodies.slice(sentBefore).at(-1);
        expect(carried && carried.question === OFF_TOPIC && !carried.guide_id && !carried.note_id && !carried.class_id,
          `the new chat sent ${JSON.stringify(carried && { question: carried.question, guide: carried.guide_id, note: carried.note_id, cls: carried.class_id })}`);
        expect(problems.length === 0, `page errors ${problems}`);
        await context.close();
      });

      if (theme === 'light') {
        await check(`${size}: H1 an attachment swapped after the offer: the button is disabled and nothing is sent as a build`, async () => {
          const { page, context, state, problems } = await session(browser, { width, height });
          await page.goto(BASE + '/home');
          await page.waitForSelector('.chat-home textarea');
          await page.waitForTimeout(900);
          await page.setInputFiles('input[type=file]', { name: 'chapter-A.txt', mimeType: 'text/plain', buffer: Buffer.from('A '.repeat(100)) });
          await page.waitForSelector('text=chapter-A.txt', { timeout: 8000 });
          await page.fill('.chat-home textarea', 'make a Learn set from this file');
          await page.keyboard.press('Enter');
          const button = page.locator('.plan-btn', { hasText: 'Make a Learn set from chapter-A.txt' });
          await button.waitFor({ timeout: 8000 });
          expect(!(await button.isDisabled()), 'enabled while chapter-A.txt is attached');
          await page.click('button[aria-label="Remove chapter-A.txt"]');
          await page.setInputFiles('input[type=file]', { name: 'chapter-B.txt', mimeType: 'text/plain', buffer: Buffer.from('B '.repeat(100)) });
          await page.waitForSelector('text=chapter-B.txt', { timeout: 8000 });
          await page.waitForTimeout(300);
          expect(await button.isDisabled(), 'the button is disabled once its file is gone');
          expect(await page.locator('.plan-changed').count() === 1, 'it says what changed');
          await button.click({ force: true }).catch(() => {});
          await page.waitForTimeout(1200);
          expect(state.chatBodies.length === 1, `nothing more was sent (${state.chatBodies.length})`);
          expect(state.chatBodies.every(body => !body.tool), 'no build was sent');
          await shot(page, `${size}-h1-swapped`);
          expect(problems.length === 0, `page errors ${problems}`);
          await context.close();
        });

        for (const [ask_, label, tool, opened] of [['quiz me on Cell Biology', QUIZ_OFFER, 'build_guide', 'quiz'],
                                                   ['give me a practice set on Cell Biology', PRACTICE_OFFER, 'practice', 'practice']]) {
          await check(`${size}: ${opened === 'quiz' ? 'M2' : 'M3'} ${opened} on a guide that lacks it: one button, then the press opens it on that same guide`, async () => {
            const { page, context, state, problems } = await session(browser, { width, height });
            await ask(page, ask_);
            const button = page.locator('.plan-btn', { hasText: label });
            await button.waitFor({ timeout: 8000 });
            expect(state.chatBodies.length === 1 && !state.chatBodies[0].tool, 'typed: nothing named a tool');
            await button.click();
            // Wide: T6's card for the tool on that same guide; a phone has no pane, so the tool's own page opens.
            await page.waitForFunction(([selector, href]) => document.querySelector(selector) || location.pathname === href,
              [`[data-pane-card="${opened}:${READY}"]`, `/${opened}/${READY}`], { timeout: 8000 });
            const sent = state.chatBodies.at(-1);
            expect(sent.tool === tool && sent.guide_id === READY && sent.material_hash === 'h-guide-cells' && (opened === 'practice' || sent.open_tool === 'quiz'),
              `sent ${JSON.stringify({ tool: sent.tool, open_tool: sent.open_tool, guide_id: sent.guide_id, hash: sent.material_hash })}`);
            expect(await noSideScroll(page), 'no sideways scroll');
            await shot(page, `${size}-${opened}-opened`);
            expect(problems.length === 0, `page errors ${problems}`);
            await context.close();
          });
        }

        for (const opened of ['learn', 'quiz']) {
          await check(`${size}: ${opened} on a notes-only guide: the press builds on that same guide, which then opens showing its questions`, async () => {
            const { page, context, state, problems } = await session(browser, { width, height });
            const guidesBefore = state.guides.length;
            await ask(page, `${opened === 'quiz' ? 'quiz' : 'learn'} on Pledge Test please`);
            const button = page.locator('.plan-btn', { hasText: opened === 'quiz' ? 'Make a quiz from Pledge Test' : 'Make a Learn set from Pledge Test' });
            await button.waitFor({ timeout: 8000 });
            await button.click();
            const tab = opened === 'quiz' ? `/quiz/${NOTES_ONLY}` : `/learn/${NOTES_ONLY}`;
            await page.waitForFunction(([selector, href]) => document.querySelector(selector) || location.pathname === href,
              [`[data-pane-card="${opened}:${NOTES_ONLY}"]`, tab], { timeout: 8000 }).catch(async error => {
              await shot(page, `${size}-${opened}-same-guide-timeout`);
              console.log('     url', page.url(), JSON.stringify((await page.evaluate(() => document.body.innerText)).slice(-500)));
              throw error;
            });
            const sent = state.chatBodies.at(-1);
            expect(sent.tool === 'build_guide' && sent.open_tool === opened && sent.guide_id === NOTES_ONLY && sent.material_hash === 'h-guide-pledge',
              `sent ${JSON.stringify({ tool: sent.tool, open_tool: sent.open_tool, guide_id: sent.guide_id })}`);
            expect(state.guides.length === guidesBefore, 'no new guide');
            // The original guide's own page for the tool shows its questions: Learn asks the first; Quiz counts them.
            if (new URL(page.url()).pathname !== tab) await page.goto(BASE + tab + (opened === 'learn' ? '?checkin=1' : ''));
            const shown = opened === 'learn' ? 'Question 1\\?' : 'of \\d+ · about';
            await page.waitForFunction(pattern => new RegExp(pattern).test(document.body.innerText), shown, { timeout: 10000 }).catch(async error => {
              console.log('     url', page.url(), JSON.stringify((await page.evaluate(() => document.body.innerText)).slice(0, 400)));
              throw error;
            });
            await shot(page, `${size}-${opened}-same-guide`);
            expect(problems.length === 0, `page errors ${problems}`);
            await context.close();
          });
        }

        await check(`${size}: practice from a note: one press, and the board opens with its problems and no Generate button`, async () => {
          const problemsSet = { title: 'Lecture notes — Practice Problems', subject_area: 'Biology', problems: Array.from({ length: 10 }, (_, i) => ({ prompt: `Practice problem ${i + 1}: explain step ${i + 1}.`, answer: 'x' })), progress: {} };
          const { page, context, state, problems } = await session(browser, { width, height, setup: s => {
            s.practiceStates = { [NOTE_SET]: problemsSet };
            s.guides.push({ id: NOTE_SET, title: 'Lecture notes — Practice Problems', folder_id: null, study_guide: '', notes: 'Mitochondria make energy.', flashcards: [], created_at: new Date().toISOString() });
          } });
          await ask(page, 'make a practice set from my lecture notes');
          const button = page.locator('.plan-btn', { hasText: NOTE_PRACTICE });
          await button.waitFor({ timeout: 8000 });
          await button.click();
          await page.waitForFunction(() => document.body.textContent.includes('Opening Practice for Lecture notes'), null, { timeout: 8000 });
          expect(state.chatBodies.filter(body => body.tool).length === 1, 'one press');
          await page.goto(BASE + `/practice/${NOTE_SET}`);
          await page.waitForSelector('.practice-prompt', { timeout: 8000 });
          await page.waitForFunction(() => /Practice problem 1/.test(document.querySelector('.practice-prompt')?.textContent || ''), null, { timeout: 8000 });
          const generate = await page.$$eval('button', items => items.filter(item => item.textContent.trim() === 'Generate').length);
          expect(generate === 0, 'no Generate button');
          await shot(page, `${size}-note-practice-board`);
          expect(problems.length === 0, `page errors ${problems}`);
          await context.close();
        });

        await check(`${size}: flashcards on a guide with question-and-answer pairs open at once; a notes-only guide gets one button`, async () => {
          const { page, context, state, problems } = await session(browser, { width, height });
          await ask(page, 'make flashcards for Nursing Pharmacology');
          await page.waitForFunction(([selector, href]) => document.querySelector(selector) || location.pathname + location.search === href,
            [`[data-pane-card="flashcards:${PAIRS}"]`, `/flashcards/study?guideId=${PAIRS}`], { timeout: 8000 });
          expect(await page.locator('.cordia-tutor-message.ai .plan-btn').count() === 0, 'no button');
          expect(state.chatBodies.length === 1 && !state.chatBodies[0].tool, 'nothing pressed or built');
          await shot(page, `${size}-flashcards-from-pairs`);
          await ask(page, 'make flashcards for Pledge Test');
          await page.locator('.plan-btn', { hasText: FLASH_OFFER }).waitFor({ timeout: 8000 });
          expect(problems.length === 0, `page errors ${problems}`);
          await context.close();
        });
      }

      await check(`${theme} ${size}: a general answer lands first and the unchecked line follows it`, async () => {
        const { page, context, state, problems } = await session(browser, { width, height, theme, setup: s => { s.claims = ['Rembrandt', '1642']; s.claimsDelay = 1500; } });
        await ask(page, 'Who painted The Night Watch?');
        await page.waitForSelector('text=Rembrandt painted it in 1642', { timeout: 8000 });
        expect(await page.locator('.cordia-tutor-unchecked').count() === 0, 'the answer does not wait for the check');
        await page.waitForSelector('.cordia-tutor-unchecked', { timeout: 6000 });
        const text = await page.textContent('.cordia-tutor-unchecked');
        expect(text === 'Unchecked: Rembrandt, 1642. Pick a guide or attach your notes and I’ll check them.', `line: ${text}`);
        expect(state.claimChecks === 1, `one check (${state.claimChecks})`);
        expect(await noSideScroll(page), 'no sideways scroll');
        await page.waitForTimeout(300);
        await shot(page, `${theme}-${size}-3-unchecked`);
        expect(problems.length === 0, `page errors ${problems}`);
        await context.close();
      });
    }
  }

  await check('no claims: no line and no label; a failed check: no line but the label stays (round 15)', async () => {
    for (const [setup, label] of [[s => { s.claims = []; }, 0], [s => { s.claimsFail = true; s.claims = ['Rembrandt']; }, 1]]) {
      const { page, context, state } = await session(browser, { setup });
      await ask(page, 'Who painted The Night Watch?');
      await page.waitForSelector('text=Rembrandt painted it in 1642', { timeout: 8000 });
      await page.waitForTimeout(1200);
      expect(state.claimChecks === 1, `checked once (${state.claimChecks})`);
      expect(await page.locator('.cordia-tutor-unchecked').count() === 0, 'no line');
      expect(await page.locator('.cordia-tutor-source.is-general').count() === label, `the General knowledge label: ${label} (found ${await page.locator('.cordia-tutor-source.is-general').count()})`);
      await context.close();
    }
    const { page, context, state } = await session(browser, { setup: s => { s.claims = ['Rembrandt']; } });
    await ask(page, 'I need practice problems on heart failure, digoxin and diuretics');
    await page.waitForSelector('.tool-card, .cordia-tutor-guide-link', { timeout: 8000 });
    await page.waitForTimeout(800);
    expect(!state.claimChecks, 'a reply that is not a general answer is never checked');
    await context.close();
  });

  await check('reopening the chat keeps the line (the server keeps it on the message)', async () => {
    const { page, context } = await session(browser, { setup: s => { s.claims = ['Rembrandt', '1642']; } });
    await ask(page, 'Who painted The Night Watch?');
    await page.waitForSelector('.cordia-tutor-unchecked', { timeout: 8000 });
    // Away and back through the sidebar's Recent chats: the conversation is read again from the server.
    await page.goto(BASE + '/library');
    await page.waitForTimeout(800);
    await page.click('text=Who painted The Night Watch?');
    await page.waitForSelector('text=Rembrandt painted it in 1642', { timeout: 8000 });
    await page.waitForTimeout(500);
    expect(await page.locator('.cordia-tutor-unchecked').count() === 1, 'the line is still there');
    await context.close();
  });

  await check('a guide that has its questions: Learn opens at once in the pane, no button, nothing built', async () => {
    const { page, context, state, problems } = await session(browser);
    await ask(page, 'set up Learn for this');
    await page.waitForSelector(`[data-pane-card="learn:${READY}"]`, { timeout: 8000 });
    expect(await page.locator('.cordia-tutor-message.ai .plan-btn').count() === 0, 'no button');
    expect(state.chatBodies.length === 1 && !state.chatBodies[0].tool, 'one typed message, no tool named');
    expect(await page.locator(`#tool-pane`).count() === 1 || page.url().includes(`/learn/${READY}`), `Learn opened (${page.url()})`);
    await shot(page, 'side-a-learn-opened');
    expect(problems.length === 0, `page errors ${problems}`);
    await context.close();
  });

  await check('a guide without flashcards yet: one button naming the build and the guide; the press builds and opens them', async () => {
    const { page, context, state, problems } = await session(browser);
    await ask(page, 'make flashcards for Pledge Test');
    const button = page.locator('.plan-btn', { hasText: FLASH_OFFER });
    await button.waitFor({ timeout: 8000 });
    expect(await page.locator('.cordia-tutor-message.ai .plan-btn').count() === 1, 'one button');
    expect(state.chatBodies.length === 1 && !state.chatBodies[0].tool, 'typed: nothing named a tool');
    await shot(page, 'side-b-offer');
    await button.click();
    await page.waitForSelector(`[data-pane-card="flashcards:${MADE}"]`, { timeout: 8000 });
    const sent = state.chatBodies.at(-1);
    expect(state.chatBodies.length === 2 && sent.tool === 'build_guide' && sent.open_tool === 'flashcards' && sent.guide_id === NOTES_ONLY && !sent.note_id
      && sent.material_hash === 'h-guide-pledge',
      `sent ${JSON.stringify({ tool: sent.tool, open_tool: sent.open_tool, guide_id: sent.guide_id, note_id: sent.note_id })}`);
    await shot(page, 'side-b-built');
    expect(problems.length === 0, `page errors ${problems}`);
    await context.close();
  });

  for (const width of [320, 390]) {
    await check(`L8 ${width}px: a long offer label wraps so the material's whole name stays readable`, async () => {
      const label = `Make flashcards from ${LONG}`;
      const { page, context } = await session(browser, { width, height: 800, setup: s => {
        s.chatReply = () => ({ action: 'offer_tool', answer: 'I can do that. Press the button to start.',
          study_plan: { guide: null, test_date: null, exam: null, actions: [{ kind: 'build', label, prompt: label, tool: 'build_guide', open: 'flashcards',
            material: { key: 'guide', id: NOTES_ONLY, title: 'Pledge Test', hash: 'h' } }] } });
      } });
      await ask(page, 'make flashcards for this');
      const button = page.locator('.plan-btn').first();
      await button.waitFor({ timeout: 8000 });
      await page.waitForTimeout(800);  // past the reply's own entrance
      const look = await button.evaluate(node => {
        const box = node.getBoundingClientRect(); const span = node.querySelector('.plan-face span');
        return { right: box.right, width: window.innerWidth, height: box.height, sh: span.scrollHeight, ch: span.clientHeight, sw: span.scrollWidth, cw: span.clientWidth,
          cut: span.scrollHeight > span.clientHeight + 1 || span.scrollWidth > span.clientWidth + 1, text: span.textContent,
          lines: Math.round(span.getBoundingClientRect().height / parseFloat(getComputedStyle(span).lineHeight)) };
      });
      await shot(page, `l8-${width}`);
      expect(look.right <= look.width && look.height >= 44, `fits: ${JSON.stringify(look)}`);
      expect(!look.cut && look.text === label, `the whole label shows, wrapped, the material's name included: ${JSON.stringify(look)}`);
      // At 320px the composer's send button runs past the edge (known, not this check's), so the page check is at 390.
      if (width >= 390) expect(await noSideScroll(page), 'no sideways scroll');
      await context.close();
    });
  }

  await check('an old build button in a saved chat (no material identity): its press builds nothing and offers again', async () => {
    const { page, context, state, problems } = await session(browser, { setup: s => {
      s.tutor.messages = [{ role: 'user', text: "I'm studying for my bio final" },
        { role: 'ai', text: "Let's get you ready. I'll turn Lecture notes into a Learn set first.", study_plan: { guide: null, test_date: null, exam: null,
          actions: [{ kind: 'build', label: 'Build the Learn set', prompt: 'Build the Learn set', tool: 'build_guide' }] } }];
    } });
    await page.goto(BASE + '/library');
    await page.waitForTimeout(800);
    await page.click("text=I'm studying for my bio final");
    const old = page.locator('.plan-btn', { hasText: 'Build the Learn set' });
    await old.waitFor({ timeout: 8000 });
    await old.click();
    await page.waitForFunction(() => document.body.textContent.includes('That button is from an earlier chat, so I made nothing.'), null, { timeout: 8000 });
    const sent = state.chatBodies.at(-1);
    expect(state.chatBodies.length === 1 && sent.tool === 'build_guide' && !sent.material_hash,
      `sent as a press without a hash: ${JSON.stringify({ tool: sent.tool, hash: sent.material_hash, n: state.chatBodies.length })}`);
    expect(await old.isDisabled(), 'the old button is no longer live');
    expect(await page.locator('.plan-btn', { hasText: OFFER }).count() === 1, 'the fresh offer names the material');
    await shot(page, 'old-button-answered');
    expect(problems.length === 0, `page errors ${problems}`);
    await context.close();
  });

  for (const [size, width, height] of sizes) {
    await check(`${size}: a practice set the Tutor made opens its guide page with no study set made and no spend (review J1)`, async () => {
      const id = 'a0000000-0000-4000-8000-000000000014';
      const { page, context, state, problems } = await session(browser, { width, height, setup: s => {
        s.guides.push({ id, title: 'Lecture notes — Practice Problems', folder_id: null, study_guide: '', flashcards: [], created_at: new Date().toISOString(),
          notes: 'Mitochondria make energy for the cell through respiration. '.repeat(6), source_type: 'practice', source_title: 'Lecture notes' });
      } });
      const spends = [];
      page.on('request', request => { if (request.method() === 'POST' && /\/(generate|study-set|quiz\/[^/]+\/session)\b/.test(request.url())) spends.push(request.url()); });
      await page.goto(BASE + `/guide/${id}`);
      await page.waitForSelector('.guide-practice-only', { timeout: 10000 });
      await page.waitForTimeout(2500);
      expect(spends.length === 0, `nothing was generated: ${spends}`);
      expect(await page.locator('.guide-practice-only a, .guide-practice-only button', { hasText: 'Open Practice' }).count() === 1, 'Practice opens from it');
      expect(await noSideScroll(page), 'no sideways scroll');
      await shot(page, `${size}-practice-guide-page`);
      expect(problems.length === 0, `page errors ${problems}`);
      await context.close();
    });
  }

  await check('with nothing selected: one line to pick a guide, and no button', async () => {
    const { page, context, state } = await session(browser);
    await ask(page, 'make flashcards on the Baroque');
    await page.waitForSelector(`text=${PICK}`, { timeout: 8000 });
    await page.waitForTimeout(300);
    expect(await page.locator('.cordia-tutor-message.ai .plan-btn').count() === 0, 'no button');
    expect(state.chatBodies.every(body => !body.tool), 'nothing named a tool');
    await context.close();
  });

  await check('the study plan\'s Build the Learn set sends its tool with the prompt', async () => {
    const { page, context, state } = await session(browser);
    await ask(page, "I'm studying for my bio test");
    await page.waitForSelector('button:has-text("Build the Learn set")', { timeout: 8000 });
    await page.click('button:has-text("Build the Learn set")');
    await page.waitForFunction(() => document.body.textContent.includes('Making a Learn set from Lecture notes'), null, { timeout: 8000 });
    const sent = state.chatBodies.at(-1);
    expect(sent.question === 'Build the Learn set' && sent.tool === 'build_guide', `sent ${JSON.stringify({ question: sent.question, tool: sent.tool })}`);
    expect(!state.chatBodies[0].tool, 'a typed message never names a tool');
    await context.close();
  });

  await browser.close();
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} passed`);
  process.exit(passed === results.length ? 0 : 1);
})();

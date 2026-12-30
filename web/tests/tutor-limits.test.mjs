// L1 (Jude 2026-12-10): a Tutor message may be 20,000 characters; a paste over it becomes an attached "Pasted text"
// file; and a message that fails to send always says what happened. The server half is tests/test_tutor_limits.py.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MAX_MESSAGE_CHARS, PASTE_TITLE, chatFailureMessage, messageProblem, pasteBecomesFile, pastedTextField, pastedTitle, sendAnswered, sentPasteIds, takeLongPaste, tooLongMessage, withoutSentPastes,
} from '../lib/tutorLimits.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const GENERIC = /something went wrong/i;

test('the limit is 20,000 and the server says the same (tests/test_tutor_limits.py checks the number)', () => {
  assert.equal(MAX_MESSAGE_CHARS, 20_000);
  assert.match(tooLongMessage(), /20,000 characters/);
  assert.match(tooLongMessage(), /Attach it as a file instead/);
  assert.equal(messageProblem('x'.repeat(20_000)), '');
  assert.equal(messageProblem('x'.repeat(20_001)), tooLongMessage());
  assert.equal(messageProblem(''), '');
});

test('a paste turns into a file only when it would take the message over the limit', () => {
  const big = 'x'.repeat(20_001);
  assert.equal(pasteBecomesFile({ value: '', pasted: big }), true);
  assert.equal(pasteBecomesFile({ value: '', pasted: 'x'.repeat(20_000) }), false);
  assert.equal(pasteBecomesFile({ value: 'Summarise this: ', start: 16, end: 16, pasted: 'x'.repeat(2_400) }), false); // the 2,400-character paste of the bug
  assert.equal(pasteBecomesFile({ value: 'x'.repeat(19_990), start: 19_990, end: 19_990, pasted: 'y'.repeat(11) }), true);
  assert.equal(pasteBecomesFile({ value: 'x'.repeat(19_990), start: 19_990, end: 19_990, pasted: 'y'.repeat(10) }), false);
  // The selection a paste replaces does not count: pasting 15,000 over 10,000 selected leaves 20,000 - 10,000 + 15,000.
  assert.equal(pasteBecomesFile({ value: 'x'.repeat(20_000), start: 0, end: 10_000, pasted: 'y'.repeat(10_000) }), false);
  assert.equal(pasteBecomesFile({ value: 'x'.repeat(20_000), start: 0, end: 10_000, pasted: 'y'.repeat(10_001) }), true);
  assert.equal(pasteBecomesFile({ value: 'hello', pasted: '' }), false);
});

test('the chips are named "Pasted text", then "Pasted text 2"', () => {
  assert.equal(PASTE_TITLE, 'Pasted text');
  assert.equal(pastedTitle([]), 'Pasted text');
  assert.equal(pastedTitle([{ title: 'notes.pdf' }]), 'Pasted text');
  assert.equal(pastedTitle([{ title: 'Pasted text' }]), 'Pasted text 2');
  assert.equal(pastedTitle([{ title: 'Pasted text' }, { title: 'Pasted text 2' }]), 'Pasted text 3');
  assert.equal(pastedTitle([{ title: 'Pasted text 2' }]), 'Pasted text');
});

// A paste as the browser delivers it to a box's onPaste.
function pasteEvent(text, start = 0, end = start) {
  const event = { prevented: false, currentTarget: { selectionStart: start, selectionEnd: end }, clipboardData: { getData: type => (type === 'text/plain' ? text : '') } };
  event.preventDefault = () => { event.prevented = true; };
  return event;
}

test('a paste over 20,000 characters is taken: one text/plain file called "Pasted text", sent through attach', async () => {
  const attached = [];
  const said = [];
  const text = 'Cells are the unit of life. '.repeat(1_000); // 28,000 characters
  const event = pasteEvent(text);
  const took = takeLongPaste({ event, value: '', attachments: [], attach: (file, title) => attached.push({ file, title }), say: line => said.push(line) });
  assert.equal(took, true);
  assert.equal(event.prevented, true, 'the box gets nothing');
  assert.equal(attached.length, 1);
  assert.equal(attached[0].title, 'Pasted text');
  assert.equal(attached[0].file.name, 'Pasted text.txt');
  assert.equal(attached[0].file.type, 'text/plain');
  assert.equal(await attached[0].file.text(), text, 'every character of the paste is in the file');
  assert.deepEqual(said, []);
});

test('a paste that fits goes in the box as usual, and so does one with nothing to paste', () => {
  const attached = [];
  for (const text of ['x'.repeat(2_400), 'x'.repeat(20_000), '']) {
    const event = pasteEvent(text);
    assert.equal(takeLongPaste({ event, value: '', attachments: [], attach: () => attached.push(1), say: () => {} }), false);
    assert.equal(event.prevented, false);
  }
  assert.equal(attached.length, 0);
});

test('typed words stay in the box and the paste beside them becomes the chip', () => {
  const attached = [];
  const typed = 'Can you quiz me on this? ';
  const event = pasteEvent('y'.repeat(20_000), typed.length);
  assert.equal(takeLongPaste({ event, value: typed, attachments: [{ title: 'Pasted text' }], attach: (file, title) => attached.push(title), say: () => {} }), true);
  assert.deepEqual(attached, ['Pasted text 2']);
});

test('a long paste that cannot be attached right now is held back with a reason, never lost into the box', () => {
  const said = [];
  const big = 'x'.repeat(30_000);
  for (const [label, extra, expected] of [
    ['a file is still being read', { extracting: true }, /Wait for the file to finish reading/],
    ['the most files are attached', { attachments: [1, 2, 3, 4, 5].map(number => ({ title: `f${number}.pdf` })) }, /up to 5 files/],
  ]) {
    const event = pasteEvent(big);
    const attached = [];
    assert.equal(takeLongPaste({ event, value: '', attachments: [], attach: () => attached.push(1), say: line => said.push(line), ...extra }), true, label);
    assert.equal(event.prevented, true, label);
    assert.equal(attached.length, 0, label);
    assert.match(said.at(-1), expected, label);
  }
});

test('every failed send has its own words, and none of them is the generic one', () => {
  const failed = (parts, expected) => {
    const message = chatFailureMessage(parts);
    assert.match(message, expected, JSON.stringify(parts));
    assert.doesNotMatch(message, GENERIC, JSON.stringify(parts));
    return message;
  };
  // 422: the message was over the limit (the server's list of field errors, kept as `validation`), or something else about it.
  assert.equal(failed({ status: 422, detail: 'Something went wrong. Please try again.', validation: [{ loc: ['body', 'question'], type: 'string_too_long', msg: 'x' }] }, /too long/i), tooLongMessage());
  failed({ status: 422, validation: [{ loc: ['body', 'question'], type: 'string_too_short', msg: 'x' }] }, /Write a message first/);
  failed({ status: 422, validation: [{ loc: ['body', 'mode'], type: 'value_error', msg: 'x' }] }, /couldn't read that message/);
  failed({ status: 422 }, /couldn't read that message/);
  // 413: a chat that has grown too long, or a body that is too large.
  failed({ status: 413, detail: 'context_window_full' }, /Start a new chat/);
  failed({ status: 413, detail: 'That upload is too large.' }, /Attach it as a file instead/);
  // 429, and the plan's cap (402, which also opens the upgrade window).
  failed({ status: 429 }, /too quickly/);
  assert.equal(failed({ status: 402, detail: "You've used all 10 Tutor questions this month.", limit: { message: "You've used all 10 Tutor questions this month." } }, /used all 10 Tutor questions/), "You've used all 10 Tutor questions this month.");
  failed({ status: 402 }, /plan's Tutor limit/);
  // The server, the model, the clock and the connection.
  failed({ status: 500, detail: 'Classroom hit a temporary problem. Please try again.' }, /temporary problem/);
  failed({ status: 502, detail: "Cordia's AI service had a problem. Please try again." }, /AI service had a problem/);
  failed({ status: 503, detail: "Cordia's AI is busy right now. Please try again in a minute." }, /busy right now/);
  failed({ status: 504, detail: 'Cordia took too long to answer. Please try again.' }, /took too long/);
  failed({ failed: 'timeout' }, /took too long/);
  failed({ failed: 'network' }, /reach Cordia/);
  // Anything else still says something, and a server sentence is kept when there is one.
  failed({ status: 400, detail: 'Choose one study source' }, /Choose one study source/);
  failed({}, /couldn't answer that/);
  for (let status = 400; status <= 599; status += 1) {
    for (const detail of ['', 'Something went wrong. Please try again.']) {
      assert.doesNotMatch(chatFailureMessage({ status, detail }), GENERIC, `${status} "${detail}"`);
      assert.ok(chatFailureMessage({ status, detail }).length > 20);
    }
  }
});

test('the 422 list reaches the message: responseJson keeps it as `validation` while `detail` becomes text', () => {
  const api = read('lib/api.js');
  assert.match(api, /Array\.isArray\(data\?\.detail\)\) data = \{ \.\.\.data, validation: data\.detail \}/);
  assert.ok(api.indexOf('validation: data.detail') < api.indexOf('detail: apiErrorMessage(data.detail)'), 'kept before detail is replaced');
});

test('the Tutor hook wires it: one upload path, the failure words, the limit before any send', () => {
  const hook = read('lib/useTutorChat.js');
  // The chip is made by attachFiles (POST /extract-file-text), the existing path; no other upload or storage.
  assert.match(hook, /attach: \(file, title\) => attachFiles\(\[file\], \{ title, pasted: true \}\)/);
  assert.match(hook, /fetch\(API \+ '\/extract-file-text'/);
  assert.equal((hook.match(/\/extract-file-text/g) || []).length, 1);
  assert.match(hook, /title: title \|\| file\.name/);
  // /chat reports a timeout or no connection, and every failure goes through chatFailureMessage.
  assert.match(hook, /apiFetch\('\/chat', \{[\s\S]*?reportFailure: true/);
  assert.match(hook, /chatFailureMessage\(\{ status: data\?\.httpStatus, detail: data\?\.detail, validation: data\?\.validation, failed: data\?\.failed, limit: data\?\.limit \}\)/);
  assert.doesNotMatch(hook, /Cordia could not answer that yet/);
  // A message over the limit is refused before anything is sent, and stays in the box.
  assert.match(hook, /const tooLong = messageProblem\(question\);\n\s+if \(tooLong\) \{ setLocalError\(tooLong\); return/);
  assert.ok(hook.indexOf('messageProblem(question)') < hook.indexOf("apiFetch('/chat'"));
  assert.match(hook, /attachFiles, pasteLongText, extracting/);
});

test('both message boxes hand a paste to the hook, and the composer says when a message is too long', () => {
  const composer = read('components/Composer.js');
  assert.match(composer, /onPaste=\{onPaste\}/);
  assert.match(composer, /if \(!files\.length\) \{ pasteLongText\(event\); return; \}/);
  assert.match(composer, /messageProblem\(input\)/);
  assert.match(read('components/AIChatWidget.js'), /onPaste=\{pasteLongText\}/);
  assert.match(read('components/AIChatWidget.js'), /messageProblem\(input\)/);
});

// L1b (Jude 2026-12-10): the server screens what the student PASTED for a crisis like a typed message; uploaded files and
// readings are never screened. The marker is `pasted: true` on the chip, set only by pasteLongText, and /chat gets each
// pasted chip's whole text in `pasted_text` (tests/test_tutor_paste_screen.py is the server half).
test('pastedTextField sends the whole text of pasted chips only, never an uploaded file', () => {
  const big = 'x'.repeat(30_000);
  assert.deepEqual(pastedTextField([]), {});
  assert.deepEqual(pastedTextField(undefined), {});
  assert.deepEqual(pastedTextField([{ title: 'Hamlet.pdf', content: 'To be, or not to be' }]), {});
  // a file a student uploads by hand and names "Pasted text.txt" is not a paste (no `pasted` on it)
  assert.deepEqual(pastedTextField([{ title: 'Pasted text', content: 'a reading' }]), {});
  assert.deepEqual(pastedTextField([{ title: 'Pasted text', content: big, pasted: true }]), { pasted_text: [big] });
  assert.deepEqual(
    pastedTextField([{ title: 'Pasted text', content: 'one', pasted: true }, { title: 'Hamlet.pdf', content: 'reading' },
      { title: 'Pasted text 2', content: 'two', pasted: true }]),
    { pasted_text: ['one', 'two'] });
  assert.equal(pastedTextField([{ title: 'Pasted text', content: big, pasted: true }]).pasted_text[0].length, 30_000); // whole, never cut
});

test('only a paste marks its chip, and the Tutor hook sends the marked chips with the attachments', () => {
  const hook = read('lib/useTutorChat.js');
  // pasteLongText is the only caller that says pasted: true; the picker, the drop zone and the clip never do. (The fourth is the
  // crisis screen of a paste that never became a chip: nothing is attached there.)
  assert.equal((hook.match(/pasted: true/g) || []).length, 4);
  assert.match(hook, /attach: \(file, title\) => attachFiles\(\[file\], \{ title, pasted: true \}\)/);
  assert.match(hook, /\.\.\.\(pasted \? \{ pasted: true \} : \{\}\)/);
  assert.match(hook, /\.\.\.\(material\?\.kind === 'attachment' \? pastedTextField\(attachments\) : \{\}\),/);
  assert.match(hook, /apiFetch\('\/chat', \{[\s\S]*?pastedTextField\(attachments\)[\s\S]*?session_id: current\.id/);
  // the other callers of attachFiles (file input, drop) pass no `pasted`
  for (const file of ['components/AIChatWidget.js', 'components/Composer.js', 'pages/home.js', 'components/ClassProject.js']) {
    assert.doesNotMatch(read(file), /pasted: true/, file);
  }
});

// L1b (Jude 2026-12-10, the crisis re-check): after a send the pasted chips clear like the typed text, so a crisis paste
// never makes every later message get the 988 reply. A failed send keeps them. Uploaded files stay attached as they always did.
test('a crisis paste is answered with 988, the chip clears, and the next typed message goes without any pasted text', () => {
  const crisis = { id: 'Pasted text.txt:30000:1', title: 'Pasted text', content: 'x'.repeat(30_000), pasted: true, file: {} };
  let attachments = [crisis];
  // send 1: the chip travels in pasted_text; the server answers 200 with the 988 reply
  const first = pastedTextField(attachments);
  assert.equal(first.pasted_text.length, 1);
  const sent = sentPasteIds(attachments);
  assert.deepEqual(sent, [crisis.id]);
  const crisisReply = { httpStatus: 200, answer: "I'm really glad you told me ... call or text 988 ...", session: { id: 's1' } };
  assert.equal(sendAnswered(crisisReply), true);
  attachments = withoutSentPastes(attachments, sent);
  assert.deepEqual(attachments, []);
  // send 2: a typed message, nothing attached: no pasted_text at all
  assert.deepEqual(pastedTextField(attachments), {});
  assert.deepEqual(sentPasteIds(attachments), []);
});

test('a paste that was not a crisis clears too, and the unsaved crisis reply (no session) counts as answered', () => {
  const chip = { id: 'a', title: 'Pasted text', content: 'notes', pasted: true };
  assert.equal(sendAnswered({ httpStatus: 200, answer: 'Here is a summary.', session: { id: 's' } }), true);
  assert.equal(sendAnswered({ httpStatus: 200, answer: '988 reply, not saved' }), true);   // the extension-style reply with no session
  assert.deepEqual(withoutSentPastes([chip], sentPasteIds([chip])), []);
});

test('a failed send keeps the chip, as it keeps the typed text, so the student can send again', () => {
  for (const data of [null, undefined, {}, { failed: 'timeout', detail: 'x' }, { failed: 'network' }, { httpStatus: 500, detail: 'boom' },
    { httpStatus: 422, detail: 'too long' }, { httpStatus: 402, detail: 'limit', limit_reached: true }, { httpStatus: 409, detail: 'busy' },
    { httpStatus: 504, detail: 'took too long' }, { httpStatus: 200 }, { httpStatus: 200, answer: null }]) {
    assert.equal(sendAnswered(data), false, JSON.stringify(data));
  }
});

test('only the pasted chips a send carried go; uploaded files, other chips and later pastes stay', () => {
  const paste = { id: 'p1', title: 'Pasted text', content: 'one', pasted: true };
  const reading = { id: 'r1', title: 'Hamlet.pdf', content: 'To be, or not to be' };
  const handNamed = { id: 'h1', title: 'Pasted text', content: 'an upload named like a paste' };   // no `pasted`
  const later = { id: 'p2', title: 'Pasted text 2', content: 'pasted while the send was out', pasted: true };
  const sent = sentPasteIds([paste, reading, handNamed]);
  assert.deepEqual(sent, ['p1']);
  assert.deepEqual(withoutSentPastes([paste, reading, handNamed, later], sent), [reading, handNamed, later]);
  assert.deepEqual(withoutSentPastes(undefined, undefined), []);
});

test('the Tutor hook clears the sent chips only after an answered send, and never touches the typed-text handling', () => {
  const hook = read('lib/useTutorChat.js');
  assert.match(hook, /const sentPastes = material\?\.kind === 'attachment' \? sentPasteIds\(attachments\) : \[\];\n\s+const data = await apiFetch\('\/chat'/);
  assert.match(hook, /if \(sentPastes\.length && sendAnswered\(data\)\) setAttachments\(current => withoutSentPastes\(current, sentPastes\)\);/);
  // after the request, before the failure branch restores the question: one place for a sent message, and one more
  // (C2) for a full chat's crisis reply, where the chips the screen read clear when it answered with the reply, and one
  // (H2) for a crisis reply to a message typed while the Tutor was busy, and one for a spoken message that never went out
  assert.equal((hook.match(/withoutSentPastes\(/g) || []).length, 4);
  assert.ok(hook.lastIndexOf('withoutSentPastes(current') > hook.indexOf("apiFetch('/chat'"));
  assert.ok(hook.lastIndexOf('withoutSentPastes(current') < hook.indexOf('chatFailureMessage({ status'));
  assert.ok(hook.indexOf('withoutSentPastes(current') < hook.indexOf("apiFetch('/chat'"));
  // typed text today: cleared when sent, put back on a failure
  // (H2: a message sent from the queue leaves the box alone, and a failure of one is handed back by giveBack; a button's
  // ask, like the model explorer's Quiz me, leaves the student's draft alone either way)
  assert.match(hook, /if \(!voice && !fromQueue\) \{ if \(!button\) setInput\(''\); setRefused\(current => nextRefused\(current, \{ type: 'sent' \}\)\); \}/);
  assert.match(hook, /setSession\(current\);\n\s+giveBack\(\);/);
  // (H2b: a queued message that fails is the queue's to keep and show, never put in a box that may hold newer text)
  assert.match(hook, /const giveBack = \(\) => \{ if \(!fromQueue && !voice && !button\) setInput\(question\); \};/);
});

test('the status lines never send the model more than they did, and the web has no other cap on a message', () => {
  assert.match(read('lib/tutorStatus.mjs'), /question: String\(question \|\| ''\)\.slice\(0, 2000\)/);
  assert.doesNotMatch(read('components/Composer.js'), /maxLength|maxlength/);
  assert.doesNotMatch(read('components/AIChatWidget.js'), /maxLength|maxlength/);
});

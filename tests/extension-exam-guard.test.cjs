// The quiz and exam page check used by the extension (extension/examGuard.js), against the shared URL list.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const guard = require('../extension/examGuard.js');
const urls = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'exam_urls.json'), 'utf8'));

test('every quiz or exam address is refused', () => {
  for (const url of urls.blocked) assert.equal(guard.blockedByUrl(url), true, url);
});

test('ordinary course pages are allowed', () => {
  for (const url of urls.allowed) assert.equal(guard.blockedByUrl(url), false, url);
});

test('page markers: proctoring and quiz tool frames are refused, plain pages are not', () => {
  assert.equal(guard.blockedByMarkers({ frames: ['https://school.quiz-lti-iad-prod.instructure.com/launch'] }), true);
  assert.equal(guard.blockedByMarkers({ scripts: ['https://cdn.getproctorio.com/x.js'] }), true);
  assert.equal(guard.blockedByMarkers({ frames: ['https://school.respondus.com/f'] }), true);
  assert.equal(guard.blockedByMarkers({ proctorElement: true }), true);
  assert.equal(guard.blockedByMarkers({ frames: ['https://www.youtube.com/embed/x'], scripts: ['https://cdn.example.com/a.js'] }), false);
  assert.equal(guard.blockedByMarkers({}), false);
  assert.equal(guard.blockedByMarkers(null), false);
});

test('the message and policy link are the published ones', () => {
  assert.equal(guard.MESSAGE, "Cordia doesn't work on quizzes or exams, including their review pages.");
  assert.match(guard.POLICY_URL, /\/honor-code#quizzes-and-exams$/);
});

test('the Canvas slideshow capture file is not changed by the guard', () => {
  const content = fs.readFileSync(path.join(__dirname, '..', 'extension', 'content.js'), 'utf8');
  assert.equal(/examGuard|CordiaExamGuard/.test(content), false);
});

test('capture is refused in the background before anything is read, and the panel shows the note', () => {
  const root = path.join(__dirname, '..', 'extension');
  const background = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
  assert.match(background, /importScripts\('examGuard\.js'\)/);
  assert.match(background, /async function captureScreen\(\) \{\s*const tab = await readableTab\(\)/);
  assert.match(background, /async function scrapePage\(\) \{\s*const tab = await readableTab\(\)/);
  const html = fs.readFileSync(path.join(root, 'popup.html'), 'utf8');
  assert.match(html, /id="exam-note"[^>]*hidden/);
  assert.match(html, /honor-code#quizzes-and-exams/);
  assert.match(html, /<script src="examGuard\.js">[\s\S]*<script src="exam-note\.js">/);
  assert.match(html, /Cordia doesn't work on quizzes or exams, including their review pages\./);
});

test('the policy page carries the quizzes and exams section the link points to', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'web', 'pages', 'honor-code.js'), 'utf8');
  assert.match(page, /id="quizzes-and-exams"/);
});

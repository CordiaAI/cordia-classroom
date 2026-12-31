const state = {
  screenshot: '', scraped: null, source: null, sections: [], images: [],
  generated: null, title: '', authenticated: false,
};

const makeButton = document.getElementById('make-guide');
const saveButton = document.getElementById('save-guide');
const saveBubble = document.getElementById('save-bubble');
const saveLabel = document.getElementById('save-label');
const result = document.getElementById('result');
const resultTitle = document.getElementById('result-title');
const resultContent = document.getElementById('result-content');
const statusBox = document.getElementById('status');
const statusText = document.getElementById('status-text');
const connectLink = document.getElementById('connect');
const tutorForm = document.getElementById('tutor-form');
const tutorInput = document.getElementById('tutor-input');
const tutorSend = document.getElementById('tutor-send');
const tutorMessages = document.getElementById('tutor-messages');

const UPGRADE_URL = 'https://classroom.cordiaai.io/settings?section=subscription&upgrade=1';
const upgradeSheet = document.getElementById('upgrade-sheet');
const upgradeTitle = document.getElementById('upgrade-title');
const upgradeBody = document.getElementById('upgrade-body');
const LIMIT_TITLES = {
  guide: "You've used your 3 free study guides",
  tutor: "You've used your 10 free tutor prompts",
};

// Every 402 from Classroom opens the same upgrade sheet, wherever it came from.
function runtime(message) {
  return new Promise(resolve => chrome.runtime.sendMessage(message, response => {
    const result = chrome.runtime.lastError ? { success: false, error: chrome.runtime.lastError.message } : response;
    if (result?.limit) showUpgrade(result.limit);
    resolve(result);
  }));
}

function showUpgrade(limit = {}) {
  const pro = limit.plan === 'classroom_plus';
  const resets = limit.resets_at ? new Date(limit.resets_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }) : ''; // limits reset at midnight UTC on the 1st
  upgradeTitle.textContent = pro ? "You've reached this month's fair-use limit" : LIMIT_TITLES[limit.feature] || limit.message || 'Upgrade Cordia Classroom';
  upgradeBody.textContent = pro
    ? `${limit.message || ''}${resets ? ` It resets ${resets}.` : ''}`.trim()
    : `Pro gives you 15 study guides and 300 Cordia Tutor replies a month; Academic Weapon gives you 100 and 1,000.${resets ? ` Your free plan resets ${resets}.` : ''}`;
  upgradeSheet.querySelectorAll('#upgrade-open, .upgrade-note').forEach(node => { node.hidden = pro; });
  upgradeSheet.hidden = false;
}

async function refreshPlan() {
  const plan = await runtime({ action: 'billingStatus' });
  const guide = plan?.success ? plan.features?.guide : null;
  state.guidesLeft = guide ? guide.remaining : null;
  // The same shape as the server's 402, so a paid student is never told they are on the free plan.
  state.guideLimit = { feature: 'guide', plan: plan?.plan, resets_at: plan?.resets_at, message: `You've used all ${guide?.limit} study guides this month.` };
  makeButton.textContent = state.guidesLeft !== 0 ? 'Make guide' : plan.plan === 'classroom_plus' ? 'No guides left this month' : 'Upgrade to Pro to make more guides';
}

function storage(keys) {
  return new Promise(resolve => chrome.storage.local.get(keys, resolve));
}

function announce(message, tone = 'ready') {
  statusText.textContent = message;
  statusBox.dataset.tone = tone;
}

function step(name, status) {
  document.querySelector(`[data-step="${name}"]`).dataset.state = status;
}

function resetSteps() {
  document.querySelectorAll('.step').forEach(item => { item.dataset.state = ''; });
}

function cleanTitle(value) {
  return String(value || '')
    .replace(/\.(pdf|pptx?|docx?)$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(^|\s)\w/g, letter => letter.toUpperCase());
}

function isGenericTitle(value) {
  return !value || /^(file\s*preview|document|study material|slides?(\s*#?\d+)?|page|untitled)$/i.test(value.trim());
}

function chooseGuideTitle() {
  const sourceTitle = cleanTitle(state.source?.title);
  const headings = state.sections.map(section => cleanTitle(section.heading)).filter(title => !isGenericTitle(title));
  const content = state.sections.map(section => `${section.heading || ''} ${section.text || ''}`).join(' ');
  const assessment = cleanTitle(content.match(/\b(?:exam|test|quiz)\s*(?:review\s*)?#?\s*\d+\b/i)?.[0]);
  const topic = headings.find(title => !assessment || !title.toLowerCase().includes(assessment.toLowerCase()));
  if (assessment) return (topic ? `${assessment} — ${topic}` : assessment).slice(0, 100);
  if (!isGenericTitle(sourceTitle)) return sourceTitle.slice(0, 100);
  return (topic || 'Study Guide').slice(0, 100);
}

async function initAuth() {
  const auth = await runtime({ action: 'validateClassroomAuth' });
  state.authenticated = Boolean(auth?.authenticated);
  makeButton.disabled = !state.authenticated || state.examPage;
  tutorInput.disabled = !state.authenticated;
  tutorSend.disabled = !state.authenticated;
  connectLink.href = 'https://classroom.cordiaai.io';
  connectLink.textContent = 'Connect';
  connectLink.hidden = state.authenticated;
  announce(state.authenticated
    ? `Connected${auth.userEmail ? ` as ${auth.userEmail}` : ''}. Ready.`
    : (auth?.error || 'Connect Cordia Classroom to make and save a guide.'), state.authenticated ? 'ready' : 'warning');
  if (state.authenticated) await refreshPlan();
}

const checkExamPage = window.CordiaExamNote.watch(document.getElementById('exam-note'), runtime, blocked => { state.examPage = blocked; makeButton.disabled = !state.authenticated || blocked; }); // quiz and exam pages are never read

async function capture() {
  step('capture', 'active');
  announce('Capturing the visible study material…', 'working');
  const response = await runtime({ action: 'captureScreen' });
  if (!response?.success) {
    state.screenshot = '';
    step('capture', 'skipped');
    announce('Screen capture was unavailable. Reading the page directly…', 'working');
    return false;
  }
  state.screenshot = response.image;
  state.source = response;
  step('capture', 'done');
  return true;
}

async function scrape() {
  step('scrape', 'active');
  announce('Reading the page and attached document…', 'working');
  const response = await runtime({ action: 'scrapePage' });
  if (!response?.success) throw new Error(response?.error || 'Page reading failed.');
  state.scraped = response;
  state.source = response;
  step('scrape', 'done');
}

async function extract() {
  step('extract', 'active');
  announce('Finding the material worth studying…', 'working');
  // The screenshot only helps a page with under 400 chars of text (the server uses the same bar).
  const images = state.screenshot && (state.scraped?.text || '').trim().length < 400 ? [{ data: state.screenshot, context: 'Visible study material' }] : [];
  const content = state.scraped?.text || (state.screenshot ? '[Screenshot fallback]' : '');
  if (!content) throw new Error('Chrome could not read or capture this page. Reload the extension, then try again.');
  const response = await runtime({
    action: 'extractEducationalContent',
    content,
    images,
  });
  if (!response?.success) throw new Error(response?.error || 'Educational extraction failed.');
  state.sections = response.sections || [];
  state.images = response.use_images ? images : [];
  if (!state.sections.length) throw new Error('No educational content was found on this page.');
  step('extract', 'done');
}

async function generate() {
  step('create', 'active');
  announce('Writing the study guide…', 'working');
  const content = state.sections.map(section => `${section.heading}\n${section.text}`).join('\n\n');
  if (state.requestSource !== content) {
    state.requestSource = content;
    state.requestId = crypto.randomUUID();
  }
  const response = await runtime({ action: 'createStudyGuide', content, images: state.images, requestId: state.requestId });
  if (!response?.success) throw new Error(response?.error || 'Study-guide creation failed.');
  if (!response.study_guide) throw new Error('The server returned no study guide.');
  state.generated = response;
  state.title = chooseGuideTitle();
  step('create', 'done');
}

async function makeStudyGuide() {
  if (!state.authenticated) return initAuth();
  // Out of free guides: show the upgrade before spending the student's time on capture.
  if (state.guidesLeft === 0) return showUpgrade(state.guideLimit);
  makeButton.disabled = true;
  saveBubble.hidden = true;
  saveBubble.classList.remove('saved');
  saveLabel.textContent = 'Ready for Classroom';
  saveButton.disabled = false;
  saveButton.textContent = 'Save to Classroom';
  state.guideUrl = null;
  result.hidden = true;
  resetSteps();
  state.scraped = null;
  state.sections = [];
  state.generated = null;
  try {
    await capture();
    try {
      await scrape();
    } catch (scrapeError) {
      // A document we found but couldn't use (too large, unreadable) must not silently
      // become a screenshot of one visible page; only protected pages fall back.
      if (scrapeError?.message === window.CordiaExamGuard.MESSAGE || /^(The document|Document)/.test(scrapeError?.message || '')) throw scrapeError;
      step('scrape', 'skipped');
      announce('The page is protected. Using the visible capture instead…', 'working');
    }
    await extract();
    await generate();
    resultTitle.textContent = state.title;
    resultContent.textContent = state.generated.study_guide;
    result.hidden = false;
    document.getElementById('guide-title').textContent = state.title;
    saveBubble.hidden = false;
    await saveStudyGuide();
  } catch (error) {
    announce(error.message || 'The guide could not be created.', 'error');
  } finally {
    makeButton.disabled = state.examPage || !state.authenticated;
  }
}

function studyContext() {
  return state.sections.map(section => `${section.heading || ''}\n${section.text || ''}`).join('\n\n').trim();
}

const tutorChat = window.CordiaTutorChat.createChat({
  messages: tutorMessages,
  card: document.querySelector('.tutor-card'),
  sizeButton: document.getElementById('tutor-size'),
  newChatButton: document.getElementById('tutor-new'),
});

async function ensureTutorContext() {
  if (studyContext()) return;
  resetSteps();
  await capture();
  try {
    await scrape();
  } catch (_) {
    step('scrape', 'skipped');
  }
  await extract();
}

async function askTutor(event) {
  event.preventDefault();
  const question = tutorInput.value.trim();
  if (!question || tutorSend.disabled) return;
  if (!state.authenticated) return initAuth();
  const history = tutorChat.history();
  tutorChat.add('user', question);
  tutorInput.value = '';
  tutorSend.disabled = true;
  announce('Cordia is reading the current material…', 'working');
  const stopThinking = tutorChat.thinking();
  try {
    // 2.1.7: reading the page never blocks a message; on any failure the question goes with no page (server screens it).
    try { await ensureTutorContext(); } catch (_) { state.sections = []; resetSteps(); }
    const page = studyContext() ? state.source : null;
    const response = await runtime({
      action: 'askTutor', question, history,
      content: studyContext(), contextTitle: page?.title || 'Current study material', contextUrl: page?.url || '',
    });
    if (!response?.success) throw new Error(response?.error || 'Cordia Tutor could not answer that question.');
    stopThinking();
    tutorChat.add('assistant', response.answer);
    announce('Tutor answer ready.', 'ready');
  } catch (error) {
    stopThinking();
    if (error.message === 'context_window_full') tutorChat.contextFull();
    else tutorChat.add('assistant', error.message || 'I could not answer that yet.', { remember: false });
    announce(error.message === 'context_window_full' ? 'Start a new chat to keep going.' : error.message || 'Cordia Tutor could not answer that question.', 'error');
  } finally {
    tutorSend.disabled = false;
    tutorInput.focus();
  }
}

async function saveStudyGuide() { // runs by itself once a guide is ready; then the button opens it
  if (state.guideUrl) return chrome.tabs.create({ url: state.guideUrl });
  if (!state.generated || saveButton.disabled) return;
  saveButton.disabled = true;
  saveButton.textContent = 'Saving…';
  announce('Saving your guide to Cordia Classroom…', 'working');
  const source = state.source || {};
  const response = await runtime({
    action: 'saveStudyGuide',
    title: state.title,
    notes: state.generated.notes,
    studyGuide: state.generated.study_guide,
    flashcards: state.generated.flashcards,
    url: source.url || '',
    pageTitle: source.title || '',
    sourceType: source.sourceType || 'webpage',
  });
  if (!response?.success || !response.savedGuide?.id) {
    saveButton.disabled = false;
    saveButton.textContent = 'Save to Classroom';
    announce(response?.error || 'The guide could not be saved. Try again.', 'error');
    return;
  }
  state.guideUrl = response.guideUrl;
  saveBubble.classList.add('saved');
  saveLabel.textContent = 'Saved to Classroom';
  saveButton.disabled = false;
  saveButton.textContent = 'Open guide';
  state.requestSource = null;
  refreshPlan();
  announce('Saved to Classroom. Open the guide anytime.', 'ready');
}

makeButton.addEventListener('click', makeStudyGuide);
saveButton.addEventListener('click', saveStudyGuide);
tutorForm.addEventListener('submit', askTutor);
connectLink.addEventListener('click', () => announce('Sign in to Classroom. This panel will connect automatically.', 'working'));
// "Make guide from selection" (right-click menu) leaves this flag for the panel to start the guide.
async function startPendingGuide() {
  await authCheck;
  const { pendingGuide } = await chrome.storage.session.get('pendingGuide');
  if (!pendingGuide) return;
  await chrome.storage.session.remove('pendingGuide');
  if (state.authenticated && !makeButton.disabled) makeStudyGuide();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && ['authToken', 'userEmail'].some(key => changes[key])) initAuth();
  if (area === 'session' && changes.pendingGuide?.newValue) startPendingGuide();
});
const showPage = () => { checkExamPage(); chrome.tabs.query({ active: true, currentWindow: true }, ([tab] = []) => { document.getElementById('page-title').textContent = cleanTitle(tab?.title) || 'The page you have open'; }); }; // the tab the panel reads
showPage(); chrome.tabs.onActivated?.addListener(showPage); chrome.tabs.onUpdated?.addListener((id, change) => (change.title || change.url || change.status === 'complete') && showPage());
window.addEventListener('focus', initAuth);
document.addEventListener('visibilitychange', () => { if (!document.hidden) initAuth(); });
const authCheck = initAuth();
startPendingGuide();

document.getElementById('upgrade-open').addEventListener('click', () => chrome.tabs.create({ url: UPGRADE_URL }));
document.getElementById('upgrade-close').addEventListener('click', () => { upgradeSheet.hidden = true; });

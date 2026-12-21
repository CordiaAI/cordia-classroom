importScripts('importers.js'); // importQuizlet, importYoutube
importScripts('examGuard.js'); // CordiaExamGuard: quiz and exam pages are never read

const API = 'https://autostudy-ai.fly.dev';
const MAX_FILE_BYTES = 50 * 1024 * 1024;

// The toolbar icon and its Ctrl/Cmd+Shift+Y shortcut (_execute_action) both open the side panel.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

const SELECTION_MENU = 'make-guide-from-selection';
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: SELECTION_MENU, title: 'Make study guide from selection', contexts: ['selection'] });
});

// Open the panel inside the click's user gesture, then leave a flag the panel picks up to start
// "Make study guide"; capture already prefers the page's selected text.
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== SELECTION_MENU || !tab) return;
  chrome.sidePanel.open?.({ windowId: tab.windowId })?.catch(() => {});
  chrome.storage.session.set({ pendingGuide: Date.now() });
});

const storageGet = keys => new Promise(resolve => chrome.storage.local.get(keys, resolve));

async function apiFetch(path, options = {}, retry = true) {
  const auth = await storageGet(['authToken']);
  if (!auth.authToken) throw new Error('Sign in to Cordia Classroom first.');
  const headers = { Authorization: `Bearer ${auth.authToken}`, ...(options.headers || {}) };
  if (options.body && !(options.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  let response = await fetch(API + path, { ...options, headers });
  if (response.status === 401 && retry) {
    const sync = await syncClassroomAuth(true);
    const fresh = await storageGet(['authToken']);
    if (!sync?.authenticated || !fresh.authToken) {
      await chrome.storage.local.remove(['authToken', 'refreshToken', 'userEmail', 'look', 'panelLook']);
      throw new Error('Your Classroom session expired. Sign in again to reconnect.');
    }
    response = await fetch(API + path, { ...options, headers: { ...headers, Authorization: `Bearer ${fresh.authToken}` } });
  }
  return response;
}

async function responseData(response, fallback) {
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  const detail = data?.detail;
  const error = new Error((typeof detail === 'string' ? detail : detail?.message) || fallback);
  error.status = response.status;
  if (response.status === 402 && detail?.code === 'limit_reached') error.limit = detail;
  throw error;
}

async function activeWebTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id || !/^https?:/i.test(tab.url || '')) throw new Error('Open an HTTP or HTTPS study page first.');
  return tab;
}

async function syncClassroomAuth(forceRefresh = false) {
  const tabs = await chrome.tabs.query({ url: ['https://classroom.cordiaai.io/*'] });
  for (const tab of tabs) {
    try {
      return await chrome.tabs.sendMessage(tab.id, { action: 'syncCordiaAuth', forceRefresh });
    } catch (_) {
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['asai-bridge.js'] });
        return await chrome.tabs.sendMessage(tab.id, { action: 'syncCordiaAuth', forceRefresh });
      } catch (_) { /* Try the next Classroom tab. */ }
    }
  }
  return { authenticated: false, error: 'Sign in to Cordia Classroom, then reopen this panel.' };
}

async function validateClassroomAuth() {
  await syncClassroomAuth(false);
  const auth = await storageGet(['authToken', 'userEmail']);
  if (!auth.authToken) return { authenticated: false, error: 'Connect Cordia Classroom to make and save a guide.' };
  try {
    const profile = await responseData(await apiFetch('/auth/me'), 'Classroom could not verify this session.');
    return { authenticated: true, userEmail: profile.email || auth.userEmail || '' };
  } catch (error) {
    await chrome.storage.local.remove(['authToken', 'refreshToken', 'userEmail', 'look', 'panelLook']);
    return { authenticated: false, error: error.message };
  }
}

// Quiz and exam pages are refused before anything is captured: by address, then by what the page embeds.
const examPage = async tab => CordiaExamGuard.blockedByUrl(tab.url) || (await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: CordiaExamGuard.probeScript }).catch(() => [])).some(frame => frame.result && CordiaExamGuard.blockedByMarkers(frame.result));

async function readableTab() {
  const tab = await activeWebTab();
  if (await examPage(tab)) throw Object.assign(new Error(CordiaExamGuard.MESSAGE), { exam: true });
  return tab;
}

const examCheck = async () => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return { blocked: Boolean(tab?.id && /^https?:/i.test(tab.url || '') && await examPage(tab)) };
};

async function ensureScraper(tabId) {
  try {
    const ready = await chrome.tabs.sendMessage(tabId, { action: 'ping' });
    if (ready?.scraperVersion === 2) return;
  } catch (_) { /* Inject below. */ }
  await chrome.scripting.executeScript({ target: { tabId }, files: ['vendor/Readability.js', 'content.js'] });
}

async function captureScreen() {
  const tab = await readableTab();
  const image = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 82 });
  if (!image) throw new Error('Chrome could not capture the visible page.');
  return { image, title: tab.title || 'Study material', url: tab.url, sourceType: 'screenshot', tabId: tab.id };
}

function safeDocumentUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('The document URL is not supported.');
  return url.href;
}

function filenameFor(source, response) {
  const disposition = response.headers.get('content-disposition') || '';
  const headerName = disposition.match(/filename\*?=(?:UTF-8''|\")?([^\";]+)/i)?.[1];
  if (headerName) return decodeURIComponent(headerName.replace(/\"/g, '').trim());
  if (source.filename) return source.filename;
  return decodeURIComponent(new URL(response.url || source.url).pathname.split('/').pop() || 'study-material');
}

async function extractDocument(source) {
  const response = await fetch(safeDocumentUrl(source.url), { credentials: 'include', redirect: 'follow' });
  if (!response.ok) throw new Error(`Document download failed (${response.status}).`);
  const size = Number(response.headers.get('content-length') || 0);
  if (size > MAX_FILE_BYTES) throw new Error('The document is larger than 50 MB.');
  const blob = await response.blob();
  if (!blob.size || blob.size > MAX_FILE_BYTES) throw new Error('The document is empty or larger than 50 MB.');
  const form = new FormData();
  form.append('file', new File([blob], filenameFor(source, response), {
    type: blob.type || response.headers.get('content-type') || 'application/octet-stream',
  }));
  return responseData(await apiFetch('/extract-file-text', { method: 'POST', body: form }), 'Document extraction failed.');
}

async function frameTexts(tabId) { // text in cross-origin frames (external tools, published docs)
  const frames = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: () => (window === top ? '' : document.body?.innerText || '') }).catch(() => []);
  return frames.map(frame => frame.result?.trim()).filter(Boolean);
}

async function scrapePage() {
  const tab = await readableTab();
  await ensureScraper(tab.id);
  const source = await chrome.tabs.sendMessage(tab.id, { action: 'scrapePage' });
  if (!source) throw new Error('The page scraper returned no content.');
  if (source.kind === 'file') {
    const extracted = await extractDocument(source).catch(error => {
      throw new Error(/^The document/.test(error?.message) ? error.message : `The document could not be read: ${error?.message}`);
    });
    return { text: extracted.text, title: source.filename || tab.title || 'Study document', url: source.url, sourceType: 'file', tabId: tab.id };
  }
  if (!source.selected && (source.text || '').length < 400) source.text = [source.text, ...await frameTexts(tab.id)].join('\n\n').trim();
  if (!source.text?.trim()) throw new Error('No readable page content was found.');
  return {
    text: source.text.trim(),
    title: /^slides?(\s*#?\d+)?$/i.test((source.title || '').trim()) ? (tab.title || source.title) : (source.title || tab.title || 'Study page'),
    url: tab.url,
    sourceType: source.selected ? 'selected_text' : 'webpage',
    tabId: tab.id,
  };
}

async function extractEducationalContent(message) {
  return responseData(await apiFetch('/ingest', {
    method: 'POST',
    body: JSON.stringify({ content: message.content, images: message.images || [] }),
  }), 'Educational-content extraction failed.');
}

async function billingStatus() {
  return responseData(await apiFetch('/billing/status'), 'Classroom could not load your plan.');
}

async function createStudyGuide(message) {
  const generated = await responseData(await apiFetch('/generate', {
    method: 'POST',
    body: JSON.stringify({
      content: message.content, images: message.images || [], notes: true, study_guide: true, flashcards: true,
      request_id: message.requestId || null,
    }),
  }), 'Study-guide generation failed.');
  if (!generated.study_guide) throw new Error('The server returned no study guide.');
  return generated;
}

async function askTutor(message) {
  const answer = await responseData(await apiFetch('/chat', {
    method: 'POST',
    body: JSON.stringify({
      question: message.question,
      content: message.content,
      // The side panel holds the conversation; the server checks it still fits the model.
      history: Array.isArray(message.history) ? message.history : [],
      rich_text: true,
      mode: 'short',
      context_title: message.contextTitle || 'Current study material',
      context_url: /^https?:/i.test(message.contextUrl || '') ? message.contextUrl : null,
    }),
  }), 'Cordia Tutor could not answer that question.');
  if (answer?.answer) return answer;
  throw new Error('Cordia Tutor returned no answer.');
}

async function saveStudyGuide(message) {
  if (!message.studyGuide?.trim()) throw new Error('Create a study guide before saving.');
  const saved = await responseData(await apiFetch('/guides', {
    method: 'POST',
    body: JSON.stringify({
      title: message.title || 'Study Guide',
      notes: message.notes || null,
      study_guide: message.studyGuide,
      flashcards: message.flashcards || null,
      source_url: /^https?:/i.test(message.url || '') ? message.url : null,
      source_type: message.sourceType || 'webpage',
      source_title: message.pageTitle || message.title || 'Captured study material',
      client: 'extension',
    }),
  }), 'The guide was generated but could not be saved.');
  if (!saved?.guide?.id) throw new Error('Cordia Classroom did not confirm the saved guide.');
  // The panel saves as soon as the guide is ready and offers "Open guide"; it never navigates the student's tab.
  return { savedGuide: saved.guide, guideUrl: `https://classroom.cordiaai.io/guide/${encodeURIComponent(saved.guide.id)}` };
}

const ACTIONS = { importQuizlet, importYoutube, captureScreen, scrapePage, extractEducationalContent, createStudyGuide, saveStudyGuide, askTutor, billingStatus, examCheck };

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.action === 'syncClassroomAuth') {
    syncClassroomAuth().then(sendResponse).catch(error => sendResponse({ error: error.message }));
    return true;
  }
  if (message.action === 'validateClassroomAuth') {
    validateClassroomAuth().then(sendResponse).catch(error => sendResponse({ authenticated: false, error: error.message }));
    return true;
  }
  const action = ACTIONS[message.action];
  if (!action) return false;
  action(message)
    .then(data => sendResponse({ success: true, ...data }))
    .catch(error => sendResponse({ success: false, error: error.message, status: error.status || 0, limit: error.limit || null, exam: Boolean(error.exam) }));
  return true;
});

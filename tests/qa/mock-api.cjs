// Mocked Classroom API + Supabase Auth for local browser tests. Never hits production.
const { blockLive } = require('./no-live.cjs');
const USER = '11111111-2222-4333-8444-555555555555';
function b64(obj) { return Buffer.from(JSON.stringify(obj)).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'); }
const TOKEN = `${b64({ alg: 'HS256' })}.${b64({ sub: USER, email: 'test.student@example.com', exp: Math.floor(Date.now() / 1000) + 86400, user_metadata: { name: 'Test Student' } })}.sig`;

function sampleGuide(id, title, extra = {}) {
  const pairs = Array.from({ length: 7 }, (_, i) => `Q${i + 1}: What is concept ${i + 1} in ${title}?\nA${i + 1}: Concept ${i + 1} is an idea explained in plain words so it can be studied and recalled later on.`).join('\n');
  return { id, title, folder_id: null, created_at: new Date(Date.now() - 86400000 * 3).toISOString(), read_progress: 0.07, is_bookmarked: false,
    study_guide: pairs, notes: '- Note one\n- Note two', flashcards: Array.from({ length: 8 }, (_, i) => ({ front: `Term ${i + 1}`, back: `Definition ${i + 1}` })),
    flashcard_progress: { known: [0, 1] }, source_title: 'Lecture 3.pdf', source_type: 'file', ...extra };
}

function createState(populated) {
  return {
    populated,
    onboarding: populated ? { step: 'done', completed: true, completed_at: new Date().toISOString() } : { step: 'style', completed: false },
    meta: {},
    folders: populated ? [{ id: 'f0000000-0000-4000-8000-000000000001', name: 'Biology 101' }] : [],
    guides: populated ? [
      sampleGuide('a0000000-0000-4000-8000-000000000001', 'Pledge Test', { folder_id: 'f0000000-0000-4000-8000-000000000001' }),
      sampleGuide('a0000000-0000-4000-8000-000000000002', 'Cell Biology Basics', { is_bookmarked: true, read_progress: 0.5 }),
      sampleGuide('a0000000-0000-4000-8000-000000000003', 'Nursing Pharmacology', { domain: 'nursing' }),
    ] : [],
    notes: populated ? [{ id: 'n1', title: 'Lecture notes', content: '<p>Mitochondria make energy.</p>', updated_at: new Date().toISOString() }] : [],
    tutor: { id: 's1', status: 'idle', messages: [], conversation_version: 1, skills: [{ id: 'explain', label: 'Explain', available: true }, { id: 'organize', label: 'Organize', available: true }] },
    calls: [],
  };
}

function summary(guide) {
  const { study_guide, notes, flashcards, ...rest } = guide;
  return { ...rest, flashcard_count: flashcards?.length || 0 };
}

// Saved chats (backend routers/chats.py, docs/redesign/T5-backend-notes.md). Set state.chatsApi:
//   undefined   today's live backend: every /chats route answers 404 (the UI uses /tutor/chats)
//   'fallback'  the new backend before its migration: list and get work, editable is false, and
//               rename, move, delete and restore answer 503 { code: 'chats_not_available' }
//   'full'      the new backend with its migration: everything works
// state.chats holds the saved chats; state.tutor is the live conversation (its chat id is
// state.liveId with 'full', the session's id otherwise). state.chatsDown: /chats can't be reached.
let chatSerial = 0;
const chatId = () => `c0000000-0000-4000-8000-${String(++chatSerial).padStart(12, '0')}`;
const firstQuestion = messages => {
  const text = String((messages || []).find(message => message.role === 'user')?.text || '').split(/\s+/).filter(Boolean).join(' ');
  return text.length > 80 ? text.slice(0, 77) + '…' : text || 'Tutor chat';
};
function guideClass(state, guideId) {
  const guide = state.guides.find(item => item.id === guideId);
  return guide && state.folders.some(folder => folder.id === guide.folder_id) ? guide.folder_id : null;
}
function liveSummary(state) {
  const live = state.live || {};
  const id = state.chatsApi === 'full' ? state.liveId : state.tutor.id;
  const classId = state.chatsApi === 'full' ? (live.class_id || null) : guideClass(state, state.tutor.active_guide_id);
  return { id, title: live.renamed ? live.title : firstQuestion(state.tutor.messages), guide_id: state.tutor.active_guide_id || null, class_id: classId, ...(live.scope ? { scope: live.scope } : {}), live: true, created_at: live.created_at || state.tutor.updated_at || new Date().toISOString(), updated_at: state.tutor.updated_at || new Date().toISOString() };
}
function savedSummary(state, row) {
  const classId = state.chatsApi === 'full' ? (row.class_id || null) : guideClass(state, row.guide_id);
  return { id: row.id, title: row.title || firstQuestion(row.messages), guide_id: row.guide_id || null, class_id: classId, ...(row.scope ? { scope: row.scope } : {}), live: false, created_at: row.created_at || row.updated_at, updated_at: row.updated_at };
}
// The live conversation becomes a saved chat (a new chat or an opened one takes its place).
function saveLive(state) {
  if (!state.tutor.messages.length) return;
  const live = state.live || {};
  const id = state.chatsApi === 'full' && state.liveId ? state.liveId : chatId();
  state.chats = state.chats || [];
  state.chats.unshift({ id, guide_id: state.tutor.active_guide_id || null, class_id: state.chatsApi === 'full' ? live.class_id || null : null, scope: live.scope, title: live.renamed ? live.title : firstQuestion(state.tutor.messages), renamed: Boolean(live.renamed), messages: state.tutor.messages, created_at: live.created_at, updated_at: state.tutor.updated_at || new Date().toISOString() });
}
function freshLive(state, fields = {}) {
  state.liveId = chatId();
  state.live = { class_id: fields.class_id || null, created_at: new Date().toISOString() };
  state.tutor = { ...state.tutor, messages: fields.messages || [], active_guide_id: fields.guide_id || null, conversation_version: state.tutor.conversation_version + 1, updated_at: new Date().toISOString() };
}
// What another tab can do, for tests: delete a chat, start a new chat, or purge a deleted one.
const otherTab = {
  remove(state, id) {
    if (state.chatsApi === 'full' && id === state.liveId) { saveLive(state); freshLive(state); }
    const row = (state.chats || []).find(chat => chat.id === id);
    if (row) row.deleted_at = new Date().toISOString();
  },
  newChat(state) { saveLive(state); freshLive(state); },
  purge(state, id) { state.chats = (state.chats || []).filter(chat => chat.id !== id); },
};

// state.startFail: starting a chat fails: 'network', or [status, detail] (409 busy, 409 changed, 404 class gone).
function failStart(route, fail) {
  return fail === 'network' ? route.abort('failed') : route.fulfill({ status: fail[0], json: { detail: fail[1] } });
}

function chatsRoute(state, path, method, url, body) {
  const mode = state.chatsApi;
  const notAvailable = { status: 503, json: { detail: "Saved chats aren't set up yet.", code: 'chats_not_available' } };
  const gone = { status: 404, json: { detail: 'That chat is already gone.' } };
  const saved = () => (state.chats || []).filter(chat => !chat.deleted_at);
  const isLive = id => id === (mode === 'full' ? state.liveId : state.tutor.id);
  if (mode === 'full' && !state.liveId) state.liveId = chatId();
  let m;
  if (path === '/chats' && method === 'GET') {
    const classId = url.searchParams.get('class_id');
    let chats = saved().map(row => savedSummary(state, row));
    if (state.tutor.messages.length) chats.push(liveSummary(state));
    if (classId) chats = chats.filter(chat => chat.class_id === classId);
    chats.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
    return { json: { chats: chats.slice(0, Number(url.searchParams.get('limit')) || 30), editable: mode === 'full' } };
  }
  if (path === '/chats' && method === 'POST') {
    if (state.tutor.status && state.tutor.status !== 'idle') return { status: 409, json: { detail: 'Wait for Cordia Tutor to finish before starting a new chat' } };
    if (state.tutor.messages.length) saveLive(state);
    freshLive(state, { guide_id: body.guide_id, class_id: mode === 'full' ? body.class_id : null });
    if (mode !== 'full') state.liveId = null;
    return { json: { chat: liveSummary(state), session: state.tutor } };
  }
  if ((m = path.match(/^\/chats\/([^/]+)\/open$/)) && method === 'POST') {
    const row = saved().find(chat => chat.id === m[1]);
    if (!row) return gone;
    saveLive(state);
    state.chats = state.chats.filter(chat => chat !== row);
    state.liveId = mode === 'full' ? row.id : null;
    state.live = { class_id: row.class_id || null, scope: row.scope, title: row.title, renamed: row.renamed, created_at: row.created_at };
    state.tutor = { ...state.tutor, messages: row.messages || [], active_guide_id: row.guide_id || null, conversation_version: state.tutor.conversation_version + 1, updated_at: new Date().toISOString() };
    return { json: { chat: liveSummary(state), session: state.tutor } };
  }
  if ((m = path.match(/^\/chats\/([^/]+)\/restore$/)) && method === 'POST') {
    if (mode !== 'full') return notAvailable;
    const row = (state.chats || []).find(chat => chat.id === m[1] && chat.deleted_at);
    if (!row) return gone;
    row.deleted_at = null;
    return { json: { chat: savedSummary(state, row), editable: true } };
  }
  if ((m = path.match(/^\/chats\/([^/]+)$/))) {
    const id = m[1];
    const row = saved().find(chat => chat.id === id);
    if (method === 'GET') {
      if (isLive(id) && (state.tutor.messages.length || mode === 'full')) return { json: { chat: { ...liveSummary(state), messages: state.tutor.messages, session_id: state.tutor.id, conversation_version: state.tutor.conversation_version }, editable: mode === 'full' } };
      if (!row) return gone;
      return { json: { chat: { ...savedSummary(state, row), messages: row.messages || [] }, editable: mode === 'full' } };
    }
    if (mode !== 'full') return notAvailable;
    if (method === 'PATCH') {
      const target = isLive(id) ? (state.live = state.live || {}) : row;
      if (!target) return gone;
      if ('title' in body) { target.title = String(body.title).trim(); target.renamed = true; }
      if ('class_id' in body) {
        if (body.class_id && !state.folders.some(folder => folder.id === body.class_id)) return { status: 404, json: { detail: 'Class not found' } };
        target.class_id = body.class_id || null;
      }
      return { json: { chat: isLive(id) ? liveSummary(state) : savedSummary(state, row), editable: true } };
    }
    if (method === 'DELETE') {
      if (isLive(id)) {
        if (!state.tutor.messages.length) return gone;
        saveLive(state);
        const deleted = state.chats[0];
        deleted.deleted_at = new Date().toISOString();
        freshLive(state);
        return { json: { chat: { ...savedSummary(state, deleted), deleted_at: deleted.deleted_at }, editable: true } };
      }
      if (!row) return gone;
      row.deleted_at = new Date().toISOString();
      return { json: { chat: { ...savedSummary(state, row), deleted_at: row.deleted_at }, editable: true } };
    }
  }
  return null;
}

async function install(context, state) {
  await blockLive(context); // first, so the routes below win
  await context.route(/supabase\.co\/auth\/v1\//, async route => {
    const req = route.request();
    const url = req.url();
    if (url.endsWith('/auth/v1/user')) {
      if (req.method() === 'PUT') { const body = JSON.parse(req.postData() || '{}'); state.meta = { ...state.meta, ...(body.data || {}) }; }
      return route.fulfill({ json: { id: USER, user_metadata: state.meta } });
    }
    if (url.includes('/otp')) { state.otp = JSON.parse(req.postData() || '{}'); return route.fulfill({ json: {} }); }
    if (url.includes('/verify')) {
      const body = JSON.parse(req.postData() || '{}');
      state.verified = body;
      if (body.token !== '123456') return route.fulfill({ status: 403, json: { code: 'otp_expired', msg: 'Token has expired or is invalid' } });
      return route.fulfill({ json: { access_token: TOKEN, refresh_token: 'r2', token_type: 'bearer', expires_in: 3600, user: { id: USER, phone: (body.phone || '').replace('+', '') } } });
    }
    if (url.includes('/signup')) return route.fulfill({ status: 422, json: { code: 'weak_password', msg: 'Password should contain at least one character of each: abcdefghijklmnopqrstuvwxyz, ABCDEFGHIJKLMNOPQRSTUVWXYZ, 0123456789, !@#$%^&*()_+-=[]{};\':"|<>?,./`~.' } });
    if (url.includes('/token')) return route.fulfill({ status: 400, json: { error: 'invalid_grant', error_description: 'Invalid login credentials' } });
    return route.fulfill({ json: {} });
  });
  // The new shell's switch (web/pages/api/new-shell.js) checks the token with the real Classroom
  // API on the server, which this mock can't answer (on a dev server's first start the real route
  // can hang, and the page waits on it: F3 L-d). So it is always answered here: on, as in
  // development (unless CORDIA_NEW_SHELL=off); set state.newShell to false for today's navigation.
  await context.route(/\/api\/new-shell$/, route => route.fulfill({
    json: { newShell: typeof state.newShell === 'boolean' ? state.newShell : process.env.CORDIA_NEW_SHELL !== 'off' },
    headers: { 'Cache-Control': 'private, no-store' },
  }));
  await context.route(/localhost:8000\//, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    const body = req.postData() ? (() => { try { return JSON.parse(req.postData()); } catch { return {}; } })() : {};
    state.calls.push(`${method} ${path}`);
    // A slow production API: state.latency = ms | (method, path) => ms (the cursor's walk waits for pages that load this slowly).
    if (state.latency) { const wait = typeof state.latency === 'function' ? state.latency(method, path) : state.latency; if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait)); }
    const json = data => route.fulfill({ json: data });
    let m;
    if (path === '/auth/me') return json({ user_id: USER, email: 'test.student@example.com', name: 'Test Student' });
    if (path === '/auth/profile') return json({ updated: ['university'] });
    if (path === '/feedback/reviewer-status') return json({ reviewer: false });
    // A test can make one request fail: state.failRoute = (method, path) => ({ status, json }) | undefined.
    const forced = state.failRoute?.(method, path);
    if (forced) return route.fulfill({ status: forced.status, json: forced.json || {} });
    if (path === '/folders' && method === 'GET') return json({ folders: state.folders });
    if ((m = path.match(/^\/folders\/([^/]+)$/)) && method === 'DELETE') { state.folders = state.folders.filter(item => item.id !== m[1]); return json({ deleted: true }); }
    if ((m = path.match(/^\/classes\/([^/]+)$/)) && method === 'DELETE') return json({ ok: true });
    if ((m = path.match(/^\/folders\/([^/]+)$/)) && method === 'PATCH') { const f = state.folders.find(item => item.id === m[1]); if (f) f.name = body.name; return json(f ? { folder: f } : { detail: 'Class not found' }); }
    // Canvas-linked class: set state.canvas (a /canvas/status payload) to turn these on.
    if (path === '/canvas/status' && state.canvas) return json(state.canvas);
    if ((m = path.match(/^\/classes\/([^/]+)\/deadlines$/))) return json({ deadlines: state.deadlines || [] });
    if ((m = path.match(/^\/classes\/([^/]+)$/)) && method === 'GET' && state.canvas) return json({ class: { id: m[1], code: 'MUL 101', name: 'Introduction to Music', school: 'Usaonline' }, sets: [] });
    if ((m = path.match(/^\/canvas\/courses\/(\d+)\/files$/))) return json({ files: [{ id: 1, name: 'Week 3 - Rhythm and Meter.pdf', size: 2400000, type: 'application/pdf' }, { id: 2, name: 'Syllabus.docx', size: 54000 }] });
    if ((m = path.match(/^\/canvas\/courses\/(\d+)\/grades$/))) return json(state.grades || { score: null, letter: null, weighted: false, upcoming: [] });
    if ((m = path.match(/^\/calendar\/items\/([^/]+)\/done$/)) && method === 'PUT') { state.marks = { ...(state.marks || {}), [decodeURIComponent(m[1])]: body.done }; return json({ item_key: decodeURIComponent(m[1]), done: body.done }); }
    if ((m = path.match(/^\/folders\/([^/]+)\/cover$/))) { const f = state.folders.find(item => item.id === m[1]); if (f) f.cover = method === 'DELETE' ? null : body; return json(f ? { folder: f } : { detail: 'Class not found' }); }
    if (path === '/folders' && method === 'POST') { const f = { id: 'f' + Date.now(), name: body.name }; state.folders.unshift(f); return json({ folder: f }); }
    if ((m = path.match(/^\/guides\/([^/]+)\/source$/))) return json({ source: (state.sources || {})[m[1]] || null });
    if (path === '/guides' && method === 'GET') return json({ guides: url.searchParams.get('fields') === 'summary' ? state.guides.map(summary) : state.guides });
    if (path === '/guides' && method === 'POST') {
      const g = { ...sampleGuide('b' + String(Date.now()).padStart(7, '0').slice(-7) + '-0000-4000-8000-000000000009', body.title), ...body, created_at: new Date().toISOString(), read_progress: 0, flashcard_progress: {} };
      state.guides.unshift(g); return json({ guide: g });
    }
    if ((m = path.match(/^\/guides\/([^/]+)$/))) {
      const g = state.guides.find(x => x.id === m[1]);
      if (method === 'DELETE') { state.guides = state.guides.filter(x => x.id !== m[1]); return json({ deleted: true }); }
      if (method === 'PATCH') { Object.assign(g, body); return json({ guide: g }); }
      return g ? json({ guide: g }) : route.fulfill({ status: 404, json: { detail: 'Guide not found' } });
    }
    if ((m = path.match(/^\/guides\/([^/]+)\/(bookmark|rename|move|read-progress|flashcard-progress)$/))) {
      const g = state.guides.find(x => x.id === m[1]);
      if (m[2] === 'bookmark') { g.is_bookmarked = !g.is_bookmarked; return json({ is_bookmarked: g.is_bookmarked }); }
      if (m[2] === 'rename') { g.title = body.title; return json({ title: g.title }); }
      if (m[2] === 'move') {
        const was = g.folder_id;
        g.folder_id = body.folder_id;
        (state.moveBodies = state.moveBodies || []).push(body); // what each move asked for (the checks read restore_share)
        state.sharedWith = state.sharedWith || {};
        // Undo of that move (restore_share): back in its class, shared with it again unless the student left it
        // (state.leftClasses = ['MGT 300']). The server's answer is share_restored, and left_class when it was not.
        if (body.restore_share) {
          const lost = state.unsharedWas?.[g.id];
          if (!lost) return json({ updated: true, folder_id: body.folder_id, share_restored: false });
          if ((state.leftClasses || []).includes(lost)) return json({ updated: true, folder_id: body.folder_id, share_restored: false, left_class: lost });
          state.sharedWith[g.id] = lost; delete state.unsharedWas[g.id];
          return json({ updated: true, folder_id: body.folder_id, share_restored: true });
        }
        // state.sharedWith = { guideId: 'MGT 300' }: a guide shared with a class goes private when moved (backend routers/guides.py).
        const unshared = state.sharedWith[g.id];
        if (unshared) { delete state.sharedWith[g.id]; state.unsharedWas = { ...(state.unsharedWas || {}), [g.id]: unshared }; }
        return json({ updated: true, folder_id: body.folder_id, ...(unshared ? { unshared_from: unshared } : {}) });
      }
      if (m[2] === 'flashcard-progress') { g.flashcard_progress = body; return json({ updated: true }); }
      return json({ updated: true });
    }
    if (path === '/stats/overview') return json({ total_guides: state.guides.length, cards_studied: state.populated ? 20 : 0, avg_quiz_score: 0, current_streak: 1, minutes_today: 0 });
    if (path === '/stats/streak') return json({ current_streak: state.populated ? 1 : 0, studied_today: true, week: [] });
    if (path === '/calendar/coursework') {
      if (!state.coursework) return json({ connected: false, counts: { upcoming: 0, missing: 0, completed: 0 }, upcoming: [], missing: [], completed: [] });
      const at = days => new Date(Date.now() + days * 86400000).toISOString();
      const mk = (id, title, course, days, extra = {}) => ({ id: 'canvas-' + id, title, course, due_at: at(days), points: 50, url: 'https://school.instructure.com/courses/1/assignments/' + id, done: false, type: 'assignment', ...extra });
      const upcoming = [mk(1, 'Concert Report #2', 'MUL-101-102', 1, { points: 60 }), mk(2, 'Concert #2 program', 'MUL-101-102', 1), mk(3, 'Narrative Timeline', 'REL-200-101', 3), mk(4, 'A05 Seven Ethical Frameworks Quiz', 'BUS-101-101', 6, { points: 100 }), mk(5, 'Packback #9', 'REL-200-101', 6, { points: 10 }), mk(6, 'A07AA Rough Draft, Resume', 'BUS-101-101', 7), mk(7, 'Reading response 8', 'ENG-102-104', 9)];
      const missing = [mk(10, 'A03 Career Vision Statement Video Assignment', 'BUS-101-101', -6), mk(11, 'SMART Goals', 'BUS-150-103', -4), mk(12, 'Melody Video', 'MUL-101-102', -3), mk(13, 'Develop Your Skills | Financial Literacy', 'BUS-150-103', -2), mk(14, 'Week 8 quiz', 'REL-200-101', -9)];
      const completed = Array.from({ length: 12 }, (_, i) => mk(30 + i, `Assignment ${i + 1}`, 'BUS-101-101', -(i * 3 + 1), { done: true, score: 40 + i }));
      const undated = [mk(50, 'Reflection journal', 'REL-200-101', 0, { due_at: null }), mk(51, 'Optional reading notes', 'MUL-101-102', 0, { due_at: null, points: null })];
      return json({ connected: true, counts: { upcoming: upcoming.length, missing: missing.length, completed: 170, undated: undated.length }, upcoming, undated, missing, completed });
    }
    if (path === '/stats/week') return json({ minutes: state.populated ? 95 : 0, previous_minutes: state.populated ? 60 : 0 });
    if (path === '/stats/activity') {
      const day = back => { const d = new Date(Date.now() - back * 86400000); return d.toISOString().slice(0, 10); };
      const minutes = [0, 25, 40, 0, 15, 60, 35, 0, 0, 20, 45, 30, 0, 10, 55, 70, 0, 25, 30, 0, 15, 40, 85, 20, 0, 35, 50, 0, 25, 45];
      const recent = state.populated ? minutes.map((m, i) => ({ date: day(29 - i), minutes: m, cards: m ? Math.round(m / 2) : 0 })) : minutes.map((_, i) => ({ date: day(29 - i), minutes: 0, cards: 0 }));
      const older = state.populated ? Array.from({ length: 90 }, (_, i) => ({ date: day(40 + i * 3), minutes: (i * 37) % 70, sessions: 1, cards: 5 })).filter(d => d.minutes) : [];
      return json({
        days: [...older.reverse(), ...recent.filter(d => d.minutes).map(d => ({ ...d, sessions: 2 }))],
        recent,
        by_kind: state.populated ? { read: 420, flashcard: 310, quiz: 95, timer: 60 } : { read: 0, flashcard: 0, quiz: 0, timer: 0 },
        hours: state.populated ? [0, 0, 0, 0, 0, 0, 0, 10, 25, 40, 30, 15, 20, 35, 45, 30, 25, 40, 60, 85, 110, 70, 30, 5] : Array(24).fill(0),
        classes: state.populated ? [{ id: state.folders[0]?.id || 'f1', name: 'Biology 101', minutes: 520 }, { id: 'f2', name: 'CS 101 · Intro to Programming', minutes: 260 }, { id: 'f3', name: 'Art History: Renaissance', minutes: 130 }] : [],
        quizzes: state.populated ? [62, 70, 68, 75, 81, 78, 88, 92].map((score, i) => ({ date: day(28 - i * 4), score, title: ['Cell Biology Basics', 'Nursing Pharmacology', 'Pledge Test'][i % 3] })) : [],
      });
    }
    if (path === '/stats/insights') return json(state.populated ? { answered: 12, strengths: [{ kind: 'mc', label: 'Definitions', correct: 7, total: 8 }], needs_work: [{ kind: 'app', label: 'Applying ideas', correct: 2, total: 4 }], tips: [{ text: 'Mix topics in one session.', source: 'Rohrer 2012' }] } : { answered: 0, strengths: [], needs_work: [], tips: [] });
    if (path.startsWith('/stats/')) return json({ ok: true });
    if (path === '/onboarding' && method === 'GET') return json(state.onboarding);
    if (path === '/onboarding' && method === 'PUT') { state.onboarding = { step: body.step, completed: body.step === 'done' }; return json(state.onboarding); }
    // Feature announcements (backend /onboarding/features): the account is nursing when it has nursing material,
    // so NCLEX shows in the sidebar's More menu (lib/shellTools.mjs moreTools); the rule itself is the app's.
    if (path === '/onboarding/features') return json({ stored: false, features: {}, account: { plan: state.plan || 'free', nursing: state.guides.some(g => g.domain === 'nursing') } });
    // Who can see a guide (backend PATCH /guides/{id}/visibility): Public or Link asks for the honor code first (the
    // Agree and publish sheet) until it is agreed; then the change is kept.
    if ((m = path.match(/^\/guides\/([^/]+)\/visibility$/)) && method === 'PATCH') {
      const g = state.guides.find(item => item.id === m[1]);
      if (['public', 'link'].includes(body.visibility) && !body.honor_code && !state.honorAgreed) return route.fulfill({ status: 403, json: { detail: 'honor_code_required' } });
      if (g) Object.assign(g, { visibility: body.visibility || g.visibility || 'private' });
      return json({ id: m[1], visibility: g?.visibility || body.visibility || 'private', attribution: body.attribution || 'named', review_status: 'ok' });
    }
    // NCLEX's score (backend /nclex/{id}/submit): counted from the answers sent.
    if ((m = path.match(/^\/nclex\/([^/]+)\/submit$/))) {
      const answers = Array.isArray(body.answers) ? body.answers : [];
      const correct = answers.filter(item => item && item.is_correct).length;
      return json({ score: answers.length ? Math.round((correct / answers.length) * 100) : 0, correct, total: answers.length });
    }
    // NCLEX questions for a nursing guide (backend /nclex/{id}/generate): one multiple choice, one select-all.
    if ((m = path.match(/^\/nclex\/([^/]+)\/generate$/))) return json({ questions: [
      { type: 'mcq', stem: 'A client taking digoxin has a heart rate of 52. What should the nurse do first?', options: ['Hold the dose and notify the provider', 'Give the dose as ordered', 'Give half the dose', 'Recheck in four hours'], correct_indices: [0], rationale: 'A rate under 60 is a reason to hold digoxin and report it.' },
      { type: 'sata', stem: 'Which findings suggest digoxin toxicity? Select all that apply.', options: ['Nausea', 'Yellow-green vision', 'Bradycardia', 'Hypertension'], correct_indices: [0, 1, 2], rationale: 'GI upset, visual changes and a slow rate are classic signs.' },
    ] });
    if (path === '/onboarding/checklist') return json({ extension_guide: false, learn_your_way: false, practice: false, smartnote: false });
    if (path === '/smart_notes' && method === 'GET') return json({ notes: state.notes });
    if (path === '/smart_notes' && method === 'POST') { const n = { id: 'n' + Date.now(), title: body.title, content: '' }; state.notes.unshift(n); return json({ note: n }); }
    if ((m = path.match(/^\/smart_notes\/([^/]+)$/)) && method === 'PUT') { const n = state.notes.find(item => item.id === m[1]); if (n) Object.assign(n, body); return json({ note: n }); }
    if ((m = path.match(/^\/smart_notes\/([^/]+)$/)) && method === 'DELETE') { state.notes = state.notes.filter(n => n.id !== m[1]); return json({ deleted: true }); }
    if ((m = path.match(/^\/smart_notes\/([^/]+)$/))) return json({ note: state.notes.find(n => n.id === m[1]) || state.notes[0] });
    if (path === '/calendar/blocks') {
      const at = (days, hour, minutes) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return [d.toISOString(), new Date(d.getTime() + minutes * 60000).toISOString()]; };
      return json({ blocks: state.blocks === false ? [] : [[0, 16, 45, 'work', 'Lab report: Write the methods'], [1, 15, 60, 'work', 'Lab report: Draft results'], [2, 18, 30, 'review', 'Review: Midterm']]
        .map(([days, hour, minutes, kind, title], index) => { const [starts_at, ends_at] = at(days, hour, minutes); return { id: 'b' + index, item_key: 'canvas:' + index, kind, title, starts_at, ends_at }; }) });
    }
    if (path === '/calendar/connection' && method === 'GET') return json(state.populated ? { connected: true, items: [
      { id: 'c1', title: 'Lab report [BIO-101-002]', due_at: new Date(Date.now() + 86400000).toISOString(), type: 'assignment', url: 'https://school.instructure.com/courses/1/assignments/1' },
      { id: 'c2', title: 'Midterm [BIO-101-002]', due_at: new Date(Date.now() + 3 * 86400000).toISOString(), type: 'exam' },
      ...Array.from({ length: 6 }, (_, i) => ({ id: 't' + i, title: `Reading quiz ${i + 1} [EH-102-136]`, due_at: new Date(new Date().setHours(10 + i, 0, 0, 0)).toISOString(), type: i % 2 ? 'quiz' : 'assignment' })),
    ] } : { connected: false });
    if (path === '/calendar/connection' && method === 'POST') return json({ connected: true, items: [] });
    if (path === '/tutor/session') return json(state.tutor);
    if (path === '/tutor/chats') return json({ chats: (state.chats || []).filter(chat => !chat.deleted_at).map(({ id, guide_id, title, updated_at }) => ({ id, guide_id, title, updated_at })) });
    if (path === '/chats' || path.startsWith('/chats/')) {
      if (state.chatsDown) return route.abort('failed');
      if (path === '/chats' && method === 'POST' && state.startFail) return failStart(route, state.startFail);
      if (!state.chatsApi) return route.fulfill({ status: 404, json: { detail: 'Not Found' } });
      if (state.chatsDelay) await new Promise(resolve => setTimeout(resolve, state.chatsDelay));
      const answer = chatsRoute(state, path, method, url, body);
      return answer ? route.fulfill({ status: answer.status || 200, json: answer.json }) : route.fulfill({ status: 404, json: { detail: 'Not Found' } });
    }
    if (path === '/connectors' && method === 'GET') {
      state.linked = state.linked || {};
      return json({ connectors: [['gcal', 'Google Calendar', 'Put your deadlines on your calendar.'], ['apple_calendar', 'Apple Calendar', 'Subscribe to your deadlines on iPhone and Mac.'], ['gtasks', 'Google Tasks', 'Turn deadlines into to-dos.'], ['gdrive', 'Google Drive', 'Import course files into a guide.'], ['dropbox', 'Dropbox', 'Class folders that fill your Library.'], ['gdocs', 'Google Docs', 'Import notes into a guide.'], ['notion', 'Notion', 'Import notes into a guide.'], ['gsheets', 'Google Sheets', 'Your grades and study time in a sheet.'], ['github', 'GitHub', 'Your code on programming assignments.'], ['slack', 'Slack', 'Class channels and study sessions.'], ['gmail', 'Gmail', 'Cordia texts you about emails that need a reply.'], ['outlook', 'Outlook', 'Cordia texts you about emails that need a reply.'], ['ynab', 'YNAB', 'Check your budget by text.']].map(([id, name, tagline]) => ({ id, name, tagline, available: true, connected: Boolean(state.linked[id]), ...(['gmail', 'outlook'].includes(id) ? { watch_dates: Boolean((state.watch || {})[id]) } : {}), uses: { tutor: true, assistant: true }, health: { sync_on: Boolean((state.syncing || {})[id]), last_synced_at: state.syncing?.[id] ? new Date(Date.now() - 240000).toISOString() : null, stats: state.syncing?.[id] ? (id === 'gcal' ? { blocks: 6 } : { tasks: 12 }) : {}, error: null, needs_reconnect: false } })) });
    }
    if ((m = path.match(/^\/connectors\/([a-z_]+)\/connect$/))) { state.linked = { ...(state.linked || {}), [m[1]]: true }; return json({ redirect_url: `/settings?section=connectors&connected=${m[1]}` }); }
    if ((m = path.match(/^\/connectors\/([a-z_]+)$/)) && method === 'DELETE') { delete state.linked[m[1]]; return json({ ok: true }); }
    if ((m = path.match(/^\/sync\/(gcal|gtasks)$/))) { state.syncing = { ...(state.syncing || {}), [m[1]]: method === 'POST' }; return json({ on: method === 'POST' }); }
    if (path === '/alerts' && method === 'GET') return json({ alerts: state.populated ? [...(state.extraAlerts || []),
      { id: 'canvas:1', kind: 'grade_drop', course: 'BIO-101', from: 88.5, to: 84, at: new Date().toISOString() },
      { id: 'announcement:5', kind: 'deadline', title: 'Lab report moved', summary: 'The lab report is now due Friday at noon.', course: 'BIO-101' },
      { id: 'change:x1', change_id: 'x1', kind: 'date_change', change: 'moved', title: 'Midterm [BIO-101-002]', sender: 'Prof. Dana Lee <lee@state.edu>', summary: 'The midterm moves to Friday because of the campus closure.', old_due: new Date(Date.now() + 3 * 86400000).toISOString(), new_due: new Date(Date.now() + 5 * 86400000).toISOString() },
      { id: 'exam:c2', kind: 'exam_prep', title: 'Midterm [BIO-101-002]', item_key: 'c2', days: 3, course: 'BIO-101' },
      { id: 'canvas:m', kind: 'module_done', module: 'Week 4: Cell energy', course: 'BIO-101', folder_id: 'f1', prefix: 'BIO-101 · Week 4' },
    ] : [] });
    if (path.match(/^\/plans\/[^/]+\/review-set$/) || path === '/review-sets') return json({ guide: { id: state.guides[0]?.id || 'g1', title: 'Review' } });
    if (path.match(/^\/deadline-changes\/[^/]+\/accept$/)) return json({ ok: true, blocks_removed: 1, steps_moved: 2, blocks_added: 1 });
    if ((m = path.match(/^\/mail\/(gmail|outlook)\/watch$/))) { state.watch = { ...(state.watch || {}), [m[1]]: body.on }; return json({ on: body.on, checked: 2, found: 1 }); }
    if (path === '/drive/links' && method === 'GET') return json({ links: state.driveLinks || [] });
    if (path === '/drive/links' && method === 'PUT') { state.driveLinks = [...(state.driveLinks || []), { library_folder_id: body.library_folder_id, drive_folder_id: body.drive_folder_id, drive_folder_name: body.drive_folder_name }]; return json({ imported: 4, links: state.driveLinks }); }
    if (path.startsWith('/drive/links/') && method === 'DELETE') { state.driveLinks = []; return json({ links: [] }); }
    if (path === '/drive/folders') return json({ folders: [{ id: 'df1', name: 'BIO 101 Slides', edited: '2026-10-20' }, { id: 'df2', name: 'Readings', edited: '2026-10-11' }] });
    if (path === '/drive/sync') return json({ imported: 0, links: state.driveLinks || [] });
    if (path === '/drive/save') return json({ file_id: 'x', name: 'Guide.md' });
    if (path.startsWith('/alerts/')) return json({ ok: true });
    // Phase 5 apps (backend routers/apps.py).
    if ((m = path.match(/^\/dropbox\/(links|folders|sync)/))) {
      if (m[1] === 'folders') return json({ folders: [{ id: 'id:db1', name: 'BIO 101', path: '/School/BIO 101' }, { id: 'id:db2', name: 'Lab photos', path: '/School/Lab photos' }] });
      if (m[1] === 'sync') return json({ imported: 0, links: state.dropboxLinks || [] });
      if (method === 'PUT') { state.dropboxLinks = [{ library_folder_id: body.library_folder_id, drive_folder_id: body.drive_folder_id, drive_folder_name: body.drive_folder_name }]; return json({ imported: 3, links: state.dropboxLinks }); }
      if (method === 'DELETE') state.dropboxLinks = [];
      return json({ links: state.dropboxLinks || [] });
    }
    if (path === '/github/repos') return json({ repos: [{ full_name: 'sam/cs101-lab3', private: true, pushed: '2026-10-24', branch: 'main' }, { full_name: 'sam/portfolio', private: false, pushed: '2026-09-02', branch: 'main' }] });
    if (path.match(/^\/plans\/[^/]+\/repo$/)) {
      if (method === 'PUT') state.repo = { full_name: body.full_name, branch: body.branch, url: `https://github.com/${body.full_name}` };
      if (method === 'DELETE') state.repo = null;
      const perDay = [0, 0, 1, 0, 3, 2, 0, 0, 0, 4, 1, 0, 0, 0];
      return json({ repo: state.repo ? { ...state.repo, activity: { per_day: perDay, total: 11, last: { at: new Date(Date.now() - 3 * 86400000).toISOString(), message: 'Parse the input file and handle empty lines', url: 'https://github.com' } } } : null });
    }
    if (path === '/sheets/status') return json({ auto: Boolean(state.sheetsAuto), url: state.sheetUrl || null, last: state.sheetUrl ? new Date(Date.now() - 3600000).toISOString() : null });
    if (path === '/sheets/export') { state.sheetUrl = 'https://docs.google.com/spreadsheets/d/x/edit'; return json({ spreadsheet_id: 'x', url: state.sheetUrl, classes: 4, days: 37 }); }
    if (path === '/sheets/auto') { state.sheetsAuto = body.on; return json({ auto: body.on, url: state.sheetUrl || null, last: null }); }
    if (path === '/slack/channels') return json({ channels: [{ id: 'C0000001', name: 'bio-101', member: true }, { id: 'C0000002', name: 'cs101-study-group', member: true }, { id: 'C0000003', name: 'general', member: true }, { id: 'C0000004', name: 'chem-lab-help', member: false }] });
    if (path === '/slack/watched') { if (method === 'PUT') state.slackWatched = body.channels; return json({ channels: state.slackWatched || [] }); }
    if (path === '/slack/check') return json({ checked: 14, found: 1, posted: 1 });
    if (path === '/slack/session') return json({ posted: true, reminder_at: new Date(Date.now() + 3600000).toISOString() });
    if ((m = path.match(/^\/plans\/([^/]+)(\/schedule)?$/))) {
      state.plans = state.plans || {};
      const key = decodeURIComponent(m[1]);
      const due = Date.now() + 4 * 86400000;
      if (method === 'POST' && !m[2]) state.plans[key] = { item_key: key, effort_minutes: 150, effort_basis: 'A 50-point lab write-up with a 4-part rubric.', blocks: [], steps: [
        { id: 's1', title: 'Re-read the lab handout and gather your data', minutes: 30, due_at: new Date(due - 3 * 86400000).toISOString(), done: true },
        { id: 's2', title: 'Analyze the results and make the two graphs', minutes: 60, due_at: new Date(due - 1.5 * 86400000).toISOString(), done: false },
        { id: 's3', title: 'Write the discussion and check it against the rubric', minutes: 60, due_at: new Date(due).toISOString(), done: false },
      ] };
      if (m[2] && state.plans[key]) { state.plans[key].blocks = [0, 1].map(i => ({ id: 'b' + i, starts_at: new Date(Date.now() + (i + 1) * 86400000).toISOString(), ends_at: new Date(Date.now() + (i + 1) * 86400000 + 3600000).toISOString(), status: 'planned' })); return json({ plan: state.plans[key], added: 2 }); }
      if (method === 'DELETE') { delete state.plans[key]; return json({ ok: true }); }
      return json({ plan: state.plans[key] || null, points: 50, missing: false, draft: state.draft || null, repo: state.repo ? { full_name: state.repo.full_name, branch: state.repo.branch, url: state.repo.url } : null, rubric: [{ description: 'Data analysis', points: 20, long_description: 'Graphs are labeled and support the conclusion.' }, { description: 'Discussion', points: 20 }, { description: 'Formatting', points: 10 }] });
    }
    if (path.match(/^\/plans\/[^/]+\/steps\//)) return json({ step: { id: 's', done: body.done } });
    if (path.match(/^\/plans\/[^/]+\/draft$/)) { state.draft = method === 'PUT' ? { doc_id: body.doc_id, title: body.title, url: 'https://docs.google.com/document/d/x/edit', words: 1240 } : null; return json({ draft: state.draft }); }
    if (path === '/notion/home') return json({ home: state.notionHome || null });
    if (path === '/notion/pages') return json({ pages: [{ id: 'np1', title: 'School 2026', edited: '2026-10-20' }, { id: 'np2', title: 'BIO notes', edited: '2026-10-11' }] });
    if (path === '/notion/setup') { state.notionHome = { id: body.page_id, title: body.title }; return json({ on: true, added: 7, home: state.notionHome }); }
    if (path === '/notion/sync') return json({ on: true, added: 0, done_in_notion: 1 });
    if (path === '/docs/export' || path === '/notion/export') return json({ url: 'about:blank' });
    if (path.match(/^\/connectors\/[a-z]+\/library$/)) return json({ guide: { id: 'g1', title: 'Biology lecture 4 notes' } });
    if (path === '/week') return json({ due: [
      { id: 'c1', title: 'Lab report [BIO-101-002]', course: 'BIO-101', due_at: new Date(Date.now() + 86400000).toISOString(), effort_minutes: 150, planned: true, scheduled_minutes: 120 },
      { id: 'c2', title: 'Midterm [BIO-101-002]', course: 'BIO-101', due_at: new Date(Date.now() + 3 * 86400000).toISOString(), effort_minutes: null, planned: false, scheduled_minutes: 0 },
    ], grades: [{ course: 'BIO-101', score: 84, grade: 'B' }, { course: 'EH-102', score: 92.4, grade: null }], last_week: { planned_minutes: 240, done_minutes: 180 }, next_week_minutes: 120 });
    if (path === '/week/accept') return json({ added: 3 });
    if (path === '/announcements') return json({ announcements: [
      { canvas_announcement_id: 5, title: 'Lab report moved', summary: 'The lab report is now due Friday at noon.', changes: 'deadline', course: 'BIO-101' },
      { canvas_announcement_id: 6, title: 'Welcome to week 9', summary: 'Office hours move to Tuesday this week.', changes: 'none', course: 'EH-102' },
    ] });
    if (path === '/connectors/apple_calendar/feed') return json({ url: 'https://api.example.com/calendar-feed/u.sig.ics', webcal_url: 'about:blank' });
    if (path.match(/^\/connectors\/[a-z]+\/files/)) return json({ files: [{ id: 'f1', title: 'Biology lecture 4 notes', kind: 'doc', edited: '2026-10-20' }, { id: 'f2', title: 'Syllabus', kind: 'pdf', edited: '2026-09-01' }] });
    if (path.match(/^\/connectors\/[a-z]+\/import$/)) return json({ title: 'Biology lecture 4 notes', text: 'Osmosis is the movement of water across a membrane.' });
    if (path === '/tutor/session/new') {
      if (state.startFail) return failStart(route, state.startFail);
      if (state.tutor.status && state.tutor.status !== 'idle') return route.fulfill({ status: 409, json: { detail: 'Wait for Cordia Tutor to finish before starting a new chat' } });
      state.chats = state.chats || [];
      const resumed = body.resume_id && state.chats.find(chat => chat.id === body.resume_id && !chat.deleted_at);
      if (body.resume_id && !resumed) return route.fulfill({ status: 404, json: { detail: 'Chat not found' } });
      saveLive(state);
      if (resumed) state.chats = state.chats.filter(chat => chat !== resumed);
      state.liveId = state.chatsApi === 'full' ? (resumed ? resumed.id : chatId()) : null;
      state.live = resumed ? { class_id: resumed.class_id || null, title: resumed.title, renamed: resumed.renamed, created_at: resumed.created_at } : { created_at: new Date().toISOString() };
      state.tutor = { ...state.tutor, messages: resumed ? resumed.messages : [], active_guide_id: resumed ? resumed.guide_id : body.guide_id, conversation_version: state.tutor.conversation_version + 1, updated_at: new Date().toISOString() };
      return json(state.tutor);
    }
    // The Tutor's thinking lines (backend routers/chat.py, T4b). state.statusLines: the lines about the question
    // ([] = the call failed); state.statusDelay: how long that call takes (ms); state.steps(now): the real steps so
    // far, by milliseconds since the question was sent. state.statusCalls counts the status requests.
    // state.limited: both answer 429 "Too many requests" (the per-student limit); state.stepCalls counts the polls.
    if (state.limited && (path === '/tutor/status' || path === '/tutor/steps')) {
      state[path === '/tutor/status' ? 'statusCalls' : 'stepCalls'] = (state[path === '/tutor/status' ? 'statusCalls' : 'stepCalls'] || 0) + 1;
      return route.fulfill({ status: 429, json: { detail: 'Too many requests. Wait a moment and try again.' } });
    }
    if (path === '/tutor/status') {
      state.statusCalls = (state.statusCalls || 0) + 1;
      if (state.statusDelay) await new Promise(resolve => setTimeout(resolve, state.statusDelay));
      return json({ lines: state.statusLines || [] });
    }
    if (path === '/tutor/steps') state.stepCalls = (state.stepCalls || 0) + 1;
    if (path === '/tutor/steps') return json({ steps: state.steps ? state.steps(Date.now() - (state.chatStartedAt || Date.now())) : [] });
    // The "unchecked" line's check after a general answer (backend routers/tutor.py tutor_check_claims): state.claims
    // after state.claimsDelay ms, kept on the latest message as the server does; state.claimsFail answers 500.
    // state.claimChecks counts the requests.
    if (path === '/tutor/check-claims') {
      state.claimChecks = (state.claimChecks || 0) + 1;
      if (state.claimsDelay) await new Promise(resolve => setTimeout(resolve, state.claimsDelay));
      if (state.claimsFail) return route.fulfill({ status: 500, json: { detail: 'Unexpected server error' } });
      const last = state.tutor.messages.at(-1);
      const general = last?.role === 'ai' && last.source?.type === 'general' && body.conversation_version === state.tutor.conversation_version;
      const claims = general ? state.claims || [] : [];
      if (general) last.unchecked = claims;
      return json({ claims, checked: Boolean(general) });  // round 15: `checked` says the check ran (the web hides the label only then)
    }
    if (path === '/chat') {
      state.chatStartedAt = Date.now();
      state.chatBodies = [...(state.chatBodies || []), body];
      // A plan limit (state.tutorLimit), or a conversation that moved on in another tab (the version).
      if (state.chatDelay) await new Promise(resolve => setTimeout(resolve, state.chatDelay));
      if (state.tutorLimit) return route.fulfill({ status: 402, json: { detail: { code: 'limit_reached', feature: 'tutor', message: "You've used all 10 Tutor questions on the Free plan this month." } } });
      if (body.session_id && body.conversation_version != null && body.conversation_version !== state.tutor.conversation_version) return route.fulfill({ status: 409, json: { detail: 'Tutor conversation changed. Refresh and try again.' } });
      // state.chatReply(body): a reply of its own ({ answer, study_plan, link, ... }), e.g. a study plan.
      const { answer = state.tutorReply || 'Here is a **simple** explanation from your guide.', ...extra } = state.chatReply?.(body) || {};
      state.tutor = { ...state.tutor, messages: [...state.tutor.messages, { role: 'user', text: body.question }, { role: 'ai', text: answer, ...extra }], conversation_version: state.tutor.conversation_version + 1, updated_at: new Date().toISOString() };
      // The server keeps the scope the message was sent with on the live chat (backend saved_chats.remember_scope): a guide
      // alone, else the class, else neither (All classes). That is SCOPE, so it reopens there. The class the chat is FILED in
      // (state.live.class_id: what a class's Chats tab lists) is never written by a message.
      if (state.chatsApi) state.tutor.active_guide_id = body.guide_id || null; // the session's own (claim_tutor_turn), crisis or not
      if (state.chatsApi === 'full' && !/kill myself/i.test(body.question || '')) { // a crisis turn keeps the scope it had
        state.live = { ...(state.live || {}), scope: { guide_id: body.guide_id || null, class_id: body.guide_id ? null : body.class_id || null } };
      }
      return json({ answer, ...extra, session: state.tutor });
    }
    // Learn's finished check-in (backend routers/tutor.py tutor_checkin): the Tutor's next steps join the chat.
    if (path === '/tutor/session/checkin') {
      if (state.failCheckin) return route.fulfill({ status: 409, json: { detail: 'The Tutor was busy. Your check-in is saved in Learn; try again.' } });
      state.checkin = body;
      const text = `Check-in done: ${body.right} of ${body.total} right. Next: one Learn round a day, and a final check the day before.`;
      state.tutor = { ...state.tutor, messages: [...state.tutor.messages, { role: 'ai', text, link: { href: `/learn/${body.guide_id}`, label: 'Learn' } }], conversation_version: state.tutor.conversation_version + 1 };
      return json(state.tutor);
    }
    if ((m = path.match(/^\/quiz\/([^/]+)\/history$/))) return json({ attempts: state.populated ? [{ id: 'q1', score: 80, correct_answers: 4, total_questions: 5, completed_at: new Date().toISOString() }] : [] });
    if ((m = path.match(/^\/quiz\/([^/]+)\/session$/))) {
      const questions = Array.from({ length: 6 }, (_, i) => ({ question: `Question ${i + 1}?`, options: [`Right ${i + 1}`, `Wrong A${i}`, `Wrong B${i}`, `Wrong C${i}`], correct_index: 0 }));
      // Learn's format ladder (LEARN_LADDER_V2): a longer answer with its saved Fill in the blank span,
      // short answers typed whole, and whether this account has Fill in the blank this session.
      if (body.learn) {
        const long = 'Cells use ATP to power reactions that need energy, such as building proteins';
        questions.push({ question: 'Why do cells need ATP?', options: [long, 'Cells store ATP as fat for winter months', 'ATP carries oxygen to every cell in the body', 'Cells make ATP only while they sleep'], correct_index: 0, blank: { span: 'power reactions' } });
        questions.forEach(question => { if (!question.blank) question.blank = { whole: true }; });
        const fill = (body.types || []).includes('fill') && !state.noFill;
        return json({ questions, cards: [], types: [], pro: false, fill_available: fill, blanks_building: false });
      }
      return json({ questions, cards: questions.map((_, i) => ({ type: 'mc', concepts: [i] })) });
    }
    if ((m = path.match(/^\/quiz\/([^/]+)\/submit$/))) return json({ score: 67 });
    if ((m = path.match(/^\/quiz\/([^/]+)\/why$/))) return json({ why_right: 'The guide defines it this way.', why_wrong: 'That option describes a different idea.' });
    if ((m = path.match(/^\/guides\/([^/]+)\/learn-progress$/)) && method === 'PATCH') { state.learn = body; return json({ updated: true }); }
    // state.practiceStates[guideId]: a guide's saved practice set (backend routers/practice practice_state), else none.
    if ((m = path.match(/^\/practice\/([^/]+)\/state$/))) return json({ practice: (state.practiceStates || {})[m[1]] || null });
    if (path === '/generate') return json({ study_guide: 'Q1: Where is ATP made?\nA1: In the mitochondria, through cellular respiration.', notes: '- ATP stores energy', flashcards: [{ front: 'ATP', back: 'Energy carrier' }] });
    if (path === '/lectures/usage') return json({ minutes_used: 36, minutes_limit: 120, minutes_left: 84, plan: 'free' });
    if (path === '/lectures/terms') return json({ terms: ['mitochondria', 'ATP'] });
    if (path === '/lectures/chunk') {
      const seq = Number((req.postData() || '').match(/name="seq"\r\n\r\n(\d+)/)?.[1] || 0);
      state.lectureChunks = [...(state.lectureChunks || []), seq];
      return json({ text: `Part ${seq + 1} of the lecture covers cell energy and ATP.`, minutes_charged: 0 });
    }
    if (path === '/lectures/notes') return json({ notes: [{ kind: 'heading', text: 'Cell energy', at_ms: 0 }, { kind: 'exam', text: 'ATP is made in mitochondria', at_ms: 20000 }], class_id: state.folders[0]?.id || '' });
    if (path === '/lectures/finish') return json({ title: 'Cell Energy and ATP', transcript: (body.segments || []).map(s => s.text).join(' ') + ' Mitochondria make ATP through respiration.\nATP stores energy.\nCells use ATP for work.' });
    if (path === '/lectures/transcribe-file') return json({ segments: [{ start_ms: 0, text: 'An uploaded lecture about the Krebs cycle and how cells make energy in plain terms.' }] });
    if ((m = path.match(/^\/guides\/([^/]+)\/test-format$/)) && method === 'PATCH') { state.testFormat = body.test_format; return json({ test_format: body.test_format }); }
    // state.billing: a status of its own (a paid account in tests/qa/tools-in-shell-check.cjs).
    if (path === '/billing/status' && state.billing) return json(state.billing);
    if (path === '/billing/status') return json({ plan: 'free', features: { guide: { used: 1, limit: 3 }, tutor: { used: 2, limit: 10 }, learn_my_way: { used: 0, limit: 5 }, retain_types: { remaining: 1 } }, trial_available: true });
    if (path === '/learning-style') return json({ enabled: false, style: null });
    if (path === '/explanation-preference') return json({ text: '' });
    // Discover (backend routers/discover.py). state.discover = { guides, classmates, classrooms, people,
    // delay (ms), fail (true | 'guides' | 'classrooms' | 'people', answers 500) }. A search or filter matches
    // on the title; ?from_my_classrooms=true answers with state.discover.classmates.
    if (path.startsWith('/discover/') && state.discover) {
      const d = state.discover;
      if (d.delay) await new Promise(resolve => setTimeout(resolve, d.delay));
      const kind = path.slice('/discover/'.length);
      if (d.fail === true || d.fail === kind) return route.fulfill({ status: 500, json: { detail: 'Internal Server Error' } });
      const q = (url.searchParams.get('q') || '').toLowerCase();
      if (kind === 'guides') {
        const narrowed = ['school', 'course', 'term', 'creator_type', 'size', 'updated_within'].some(name => url.searchParams.get(name));
        const source = url.searchParams.get('from_my_classrooms') === 'true' ? (d.classmates || []) : (d.guides || []);
        const found = narrowed ? [] : source.filter(g => !q || g.title.toLowerCase().includes(q));
        const limit = Number(url.searchParams.get('limit')) || 20;
        return json({ guides: found.slice(0, limit), total: found.length, facets: { schools: [{ id: 's1', name: 'Riverside State University', count: 4 }], courses: [{ id: 'c1', name: 'BIO 201', count: 2 }], terms: [{ name: 'Fall 2026', count: 3 }] } });
      }
      if (kind === 'classrooms') return json({ classrooms: (d.classrooms || []).filter(r => !q || r.name.toLowerCase().includes(q)) });
      if (kind === 'people') return json({ people: (d.people || []).filter(person => person.display_name.toLowerCase().includes(q)) });
    }
    if (path === '/search') return json({ results: state.guides.filter(g => g.title.toLowerCase().includes((url.searchParams.get('q') || '').toLowerCase())).map(g => ({ id: g.id, title: g.title })) });
    return json({});
  });
}

// Sample public sets for Discover checks: real-sounding class work, authors with and without a name.
function sampleDiscover() {
  const set = (n, title, extra = {}) => ({ id: `e0000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`, title, question_count: 24, outline: ['The big ideas, in the order the lecture covers them.'],
    studied_by: 0, author: { username: 'maya.okafor', display_name: 'Maya Okafor', initials: 'MO' }, verified: false, course: null, term: '', similar: [], ...extra });
  const guides = [
    set(1, 'Cellular respiration: glycolysis to the electron transport chain', { studied_by: 41, question_count: 38, course: { id: 'c1', code: 'BIO 201', school: 'Riverside State University' }, term: 'Fall 2026', similar: [{ id: 'e0000000-0000-4000-8000-000000000091', title: 'Cellular respiration quick review' }] }),
    set(2, 'Due process and equal protection: the cases that matter', { studied_by: 27, question_count: 52, verified: true, author: { username: 'prof.alvarez', display_name: 'Dr. Elena Alvarez', initials: 'EA', verified: true }, course: { id: 'c2', code: 'POL 310', school: 'Riverside State University' }, term: 'Fall 2026' }),
    set(3, 'Loops, functions and recursion in Python', { studied_by: 19, question_count: 31, author: null }),
    set(4, 'Florence and Rome: Renaissance art from Giotto to Raphael', { studied_by: 12, question_count: 44, author: { display_name: 'A classmate', initials: 'C' } }),
    set(5, 'Autonomic pharmacology: receptors and drug classes', { studied_by: 9, question_count: 63, course: { id: 'c3', code: 'NUR 240', school: 'Lakeshore College' }, term: 'Spring 2026' }),
  ];
  return {
    guides,
    classmates: [guides[0], set(6, 'Statistics: confidence intervals and hypothesis tests', { studied_by: 6, question_count: 29, author: { username: 'dev.patel', display_name: 'Dev Patel', initials: 'DP' }, course: { id: 'c4', code: 'MAT 150', school: 'Riverside State University' }, term: 'Fall 2026' })],
    classrooms: [{ id: 'r0000000-0000-4000-8000-000000000001', name: 'BIO 201 study group', kind: 'study_group', course: 'BIO 201', member_count: 14, join_policy: 'open', my_status: null, owner: { username: 'maya.okafor', display_name: 'Maya Okafor', initials: 'MO' } }],
    people: [{ username: 'maya.okafor', display_name: 'Maya Okafor', initials: 'MO', school: 'Riverside State University' }],
  };
}

module.exports = { install, createState, TOKEN, USER, otherTab, sampleDiscover };

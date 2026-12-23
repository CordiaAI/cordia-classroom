// k6 load test: realistic student sessions against the Classroom API (SCALE1).
//
// One virtual user is one student: opens the app (the reads the dashboard makes), asks the Tutor a question in a new
// chat, reads the answer, waits, asks a follow-up, then goes quiet for a while. Think times are drawn from ranges so
// students drift apart instead of arriving in lockstep.
//
// Targets
//   Local (free): python scripts/loadtest/local_stack.py, then  k6 run scripts/loadtest/student_session.js
//   Staging (needs Jude's OK and spend): API_URL=https://<staging app>.fly.dev TOKENS_FILE=tokens.json k6 run ...
//   NEVER point this at production: it creates chats and spends model calls on a real model.
//
// Env
//   API_URL       default http://127.0.0.1:8765 (the local stack)
//   TOKENS_FILE   a JSON list of access tokens for seeded staging accounts; unset = the local stack's load-<n> tokens
//   PEAK          peak concurrent students (default 200)
//   RAMP          seconds to reach the peak (default 60); HOLD seconds held there (default 120)
//   THINK_SCALE   multiplies every think time (default 1; 0.2 for a quick run)

import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import exec from 'k6/execution';

const API = (__ENV.API_URL || 'http://127.0.0.1:8765').replace(/\/$/, '');
const PEAK = parseInt(__ENV.PEAK || '200', 10);
const RAMP = parseInt(__ENV.RAMP || '60', 10);
const HOLD = parseInt(__ENV.HOLD || '120', 10);
const THINK = parseFloat(__ENV.THINK_SCALE || '1');
const TOKENS = __ENV.TOKENS_FILE ? JSON.parse(open(__ENV.TOKENS_FILE)) : null;

export const options = {
  scenarios: {
    students: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: `${RAMP}s`, target: PEAK },
        { duration: `${HOLD}s`, target: PEAK },
        { duration: '20s', target: 0 },
      ],
      gracefulRampDown: '90s',
    },
  },
  // Where it "breaks": a page read slower than 1 s at p95, a Tutor answer slower than 20 s at p95, or more than 1% errors.
  thresholds: {
    'http_req_duration{kind:read}': ['p(95)<1000'],
    'http_req_duration{kind:tutor}': ['p(95)<20000'],
    errors: ['rate<0.01'],
  },
  summaryTrendStats: ['avg', 'p(50)', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const errors = new Rate('errors');
const tooMany = new Counter('rate_limited_429');
const tutorTurn = new Trend('tutor_turn_ms', true);

function student() {
  const n = exec.vu.idInTest;
  const token = TOKENS ? TOKENS[(n - 1) % TOKENS.length] : `load-${n}`;
  // One address per student, as on campus Wi-Fi each laptop is its own client. Fly replaces this header with the real
  // address, so on staging the per-address limits see k6's own machines instead.
  const ip = `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
  return { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Fly-Client-IP': ip } };
}

function think(min, max) {
  sleep(THINK * (min + Math.random() * (max - min)));
}

function ok(response, name) {
  const good = check(response, { [`${name} 2xx`]: (r) => r.status >= 200 && r.status < 300 });
  errors.add(!good);
  if (response.status === 429) tooMany.add(1);
  return good;
}

function read(path, params) {
  return ok(http.get(`${API}${path}`, { ...params, tags: { kind: 'read', name: `GET ${path}` } }), `GET ${path}`);
}

function ask(params, sessionId, version, question) {
  const response = http.post(`${API}/chat`, JSON.stringify({
    question, content: '', session_id: sessionId, conversation_version: version,
  }), { ...params, timeout: '90s', tags: { kind: 'tutor', name: 'POST /chat' } });
  tutorTurn.add(response.timings.duration);
  return ok(response, 'POST /chat') ? response.json() : null;
}

// What the web app reads when a signed-in student opens it. /auth/me and /billing/status call Supabase Auth and Stripe,
// which the local stack doesn't fake, so they are read on staging only.
const OPEN_APP = ['/profiles/me', '/folders', '/guides', '/tutor/session', ...(TOKENS ? ['/auth/me', '/billing/status'] : [])];

const QUESTIONS = [
  'Can you explain the main idea of this week in two sentences?',
  'What is the difference between the two terms from today?',
  'Give me one practice question on this topic.',
  'Why does that answer work?',
];

export default function () {
  const params = student();

  group('open the app', () => {
    for (const path of OPEN_APP) read(path, params);
  });
  think(3, 10);

  group('ask the Tutor', () => {
    const fresh = http.post(`${API}/chats`, JSON.stringify({}), { ...params, tags: { kind: 'read', name: 'POST /chats' } });
    if (!ok(fresh, 'POST /chats')) return;
    const session = http.get(`${API}/tutor/session`, { ...params, tags: { kind: 'read', name: 'GET /tutor/session' } });
    if (!ok(session, 'GET /tutor/session')) return;
    let { id, conversation_version: version } = session.json();
    const first = ask(params, id, version, QUESTIONS[Math.floor(Math.random() * QUESTIONS.length)]);
    if (!first) return;
    think(15, 45); // reading the answer
    const again = http.get(`${API}/tutor/session`, { ...params, tags: { kind: 'read', name: 'GET /tutor/session' } });
    if (!ok(again, 'GET /tutor/session')) return;
    ({ id, conversation_version: version } = again.json());
    ask(params, id, version, 'Can you give me an example?');
  });
  think(30, 90); // studying before the next round
}

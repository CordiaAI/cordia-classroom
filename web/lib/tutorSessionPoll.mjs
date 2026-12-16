// The Tutor's session poll (hooks in lib/useTutorChat.js; route GET /tutor/session in backend/routers/tutor.py).
// Every few seconds the open chat asks whether the session changed. It sends the poll_version of the session it
// shows as since_version; when that is still current the server answers { id, unchanged: true, poll_version }
// with no messages, and the full session only when something moved (a reply, a crisis message, another tab or
// the extension, a new chat, the browser coming or going, a stuck run going idle). No version (the session on
// screen came from somewhere that has none, or nothing is loaded yet) asks for the full session.

export function sessionPollPath(session) {
  const version = session?.poll_version;
  return version ? `/tutor/session?since_version=${encodeURIComponent(version)}` : '/tutor/session';
}

// True for the short "nothing changed" answer: keep the session on screen as it is.
export const sessionUnchanged = answer => answer?.unchanged === true;

// Until the first session arrives the poll tries again every 3 s (a failed first read used to wait the idle 20 s),
// for FAST_RETRIES misses; then every 20 s, so an outage is not met with a request every 3 s from every open tab.
// After it arrives: 3 s while a turn runs and 20 s when idle.
export const FAST_RETRIES = 5;
export function nextPollDelay({ loaded, status, misses = 0 }) {
  if (!loaded) return misses < FAST_RETRIES ? 3000 : 20000;
  return (status || 'idle') === 'idle' ? 20000 : 3000;
}

// Every page load waits about a second for the first session (GET /tutor/session), with Send off meanwhile. The
// "Connecting to the Tutor. If this stays, refresh the page." note is for when that wait is really stuck, so it shows
// only once the session is still missing after CONNECT_GRACE_MS: not on every new chat and every refresh.
export const CONNECT_GRACE_MS = 5000;
export const showsConnecting = ({ session, slow }) => !session && Boolean(slow);

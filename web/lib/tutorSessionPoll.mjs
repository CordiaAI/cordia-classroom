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

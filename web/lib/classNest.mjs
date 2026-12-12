// The chats nested under a class in the sidebar (V7): the class's up to five newest chats, a "See all" row when
// there are more, and which classes the student left open (kept per account in this browser, cordiaOpenClasses).
// Pure, so it can be tested in Node (web/tests/class-nest.test.mjs); components/SidebarClasses.js uses it.

export const NEST_MAX = 5;
export const OPEN_KEY = 'cordiaOpenClasses';

// chats: shellTools.recentChats rows (newest first, each with classId). A class with no chats has no nest (and no arrow).
export function nestFor(chats, classId) {
  const mine = (Array.isArray(chats) ? chats : []).filter(chat => chat && chat.classId && String(chat.classId) === String(classId));
  return { rows: mine.slice(0, NEST_MAX), total: mine.length, more: mine.length > NEST_MAX };
}

// What is kept: a JSON array of class ids. Anything else reads as nothing open.
export function parseOpen(text) {
  try {
    const list = JSON.parse(text || '[]');
    return new Set(Array.isArray(list) ? list.filter(id => typeof id === 'string' && id).map(String) : []);
  } catch {
    return new Set();
  }
}

export const serializeOpen = open => JSON.stringify([...open]);

export function setOpen(open, classId, value) {
  const next = new Set(open);
  if (value) next.add(String(classId)); else next.delete(String(classId));
  return next;
}

// A class that is deleted is forgotten. `classIds` is every class the student has now; null while they are unknown.
export function pruneOpen(open, classIds) {
  if (!classIds) return open;
  const have = new Set(classIds.map(String));
  const kept = [...open].filter(id => have.has(id));
  return kept.length === open.size ? open : new Set(kept);
}

// The arrow's name ("Show chats in MA 125" / "Hide chats in MA 125").
export const toggleName = (open, code) => `${open ? 'Hide' : 'Show'} chats in ${code}`;

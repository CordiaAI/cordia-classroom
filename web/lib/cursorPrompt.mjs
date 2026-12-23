// Cordia's cursor prompt (components/CursorPrompt.js): the keys that summon it, and what it does around a walk.

// ⌘/ on a Mac, Ctrl+/ elsewhere. The character, not the physical key: on a German keyboard "/" is Shift+7, and the key
// that sits where "/" is on a US one is "-", which with Ctrl is the browser's own zoom out. Alt is left out because
// AltGr reports Ctrl+Alt, and a held key repeats: it counts once.
export function isSummonKey(event) {
  return event.key === '/' && Boolean(event.metaKey || event.ctrlKey) && !event.altKey && !event.repeat && !event.isComposing;
}

export function summonLabel(platform = '') {
  return /mac|iphone|ipad/i.test(platform) ? '⌘/' : 'Ctrl /';
}

// After a walk the student is where they asked to be, so the prompt gets out of the way. It stays when they stopped the
// walk themselves: its line under the reply says how far it got, and what they do next is usually to ask again. It
// stays too when they have started their next message in it.
export function closesAfterWalk(note, draft = '') {
  return note?.kind !== 'stopped' && !String(draft || '').trim();
}

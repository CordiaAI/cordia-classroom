// TB1 auto-scope. Under All classes, a reply that drew on one class's guides says so: "Using Music 101 · change". The
// server sends it as the reply's scope_note ({ class_id, class_name, guide_id, guide_title }), made from the guide's own
// row, and saves it with the message (backend services/tutor_sessions.py). It only says which class this answer used.
// Nothing is re-scoped or refiled by it: the picker, the chat's saved scope and the class it is filed in stay as they
// were until the student chooses "Switch this chat to ..." in its menu, which is the picker's own change.

export const SCOPE_EVENT = 'cordia:tutor-scope';

// The chip's words, or '' when the note is not a usable one (older messages and every other reply have none).
export function scopeNoteText(note) {
  const name = typeof note?.class_name === 'string' ? note.class_name.trim() : '';
  return note?.class_id && name ? `Using ${name}` : '';
}

// The chip menu's rows. onPick(classId): '' keeps (or returns to) All classes. Picking a class is the picker's change.
export function scopeNoteItems(note, onPick) {
  const name = String(note?.class_name || '').trim();
  return [
    { key: 'switch', label: `Switch this chat to ${name}`, onSelect: () => onPick(String(note.class_id)) },
    { key: 'all', label: 'Keep it on All classes', current: true, onSelect: () => onPick('') },
  ];
}

// What the chat page and the composer listen for: the same change their ClassPicker makes.
export function pickScopeClass(classId) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SCOPE_EVENT, { detail: { classId: String(classId || '') } }));
}

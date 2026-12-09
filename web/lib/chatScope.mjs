// What a Tutor chat is about, as the composer's picker shows it (S1: "a chat's scope follows the composer's
// picker"). The picker holds one scope: All classes (nothing), a class, or a guide. Whatever the chat was
// started from is only the picker's first value; every message is sent with the scope the picker shows at
// that moment, and the header shows it too. A guide is one thing in one class, so it wins over a class.
//
// The chat page (pages/home.js) and a class's composer (components/ClassProject.js) read this through
// lib/useTutorChat.js; the panel and the Tutor page keep their own material select.

// The material key the Tutor is asked about ('guide:<id>', 'note:<id>', 'attachment', 'browser' or 'none'):
// files the student attached win (as they always did), then a note or page an offer's button named, then the
// picker's guide. Never a guide the picker doesn't show: nothing is remembered from an earlier pick.
export function scopedKey({ guideId = '', attached = false, picked = '' } = {}) {
  if (attached) return 'attachment';
  if (picked) return picked;
  return guideId ? `guide:${guideId}` : 'none';
}

// The class a message is sent with. A guide in the picker sends the guide alone (the server reads its class); a
// class in the picker sends that class; All classes sends neither. The panel (not scoped) keeps its own rule:
// the picked guide's class goes with it.
export function requestClass({ scoped = false, needsTarget = false, targetClassId = '', scopeClassId = '', guideId = '', material = null } = {}) {
  if (needsTarget) return targetClassId || undefined;
  if (scoped) return guideId ? undefined : scopeClassId || undefined;
  return scopeClassId || material?.folder_id || undefined;
}

// A saved chat reopens on the scope the student last chose: its guide, else its class, else All classes.
export function scopeFromChat(chat) {
  const guideId = chat?.guide_id ? String(chat.guide_id) : '';
  return { guideId, classId: guideId ? '' : chat?.class_id ? String(chat.class_id) : '' };
}

// The chat header's scope chip: what the picker shows. All classes says so (it is a scope too, not "no chip").
// guide: { title } | null; classRow: { code, tone } | null.
export function scopeLabel({ guideId = '', guide = null, classRow = null } = {}) {
  if (guideId) return { kind: 'guide', text: guide?.title || 'This guide' };
  if (classRow) return { kind: 'class', text: classRow.code, tone: classRow.tone };
  return { kind: 'all', text: 'All classes' };
}

// The class the page works in while the picker shows a guide: that guide's own class (the rail's tools, the
// guide builder, the home headline), else the picked class.
export function effectiveClassId({ guideId = '', guide = null, classId = '' } = {}) {
  return guideId ? String(guide?.folder_id || '') : String(classId || '');
}

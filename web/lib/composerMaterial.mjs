// Which material the Tutor's composer sends with a question (hotfix H1b, Jude 2026-12-11): under "All classes" no
// guide is picked for the student. The composer used to fall back to the last guide opened (cordiaLastGuide), else
// the first guide, so "How are you today" went out about a music guide and came back "Based on ...".
//
// The fallback now runs only where a class is picked (a class's composer, the chat home with a class chosen), and
// then only among that class's own guides. Anything the student chose themselves is never touched: files they
// attached, a note or guide a button named, a guide the Tutor just made, the guide a saved chat is about.
// (S1's chat scope, lib/chatScope.mjs, replaces this whole file: its picker is the only thing that picks material.)

// What the hook's fallback effect should do when the material it holds is not on offer any more.
// Returns { key, auto } to set (auto: it was picked for the student, not by them), or null to leave it as it is.
//   contextKey: the key held now ('' = nothing yet, 'none' = the student chose no material).
//   autoKey: the key the fallback picked, '' when the held one is the student's.
//   allClasses: no class is picked in the composer.
//   materials: [{ key }] on offer (already limited to the picked class).
export function fallbackPick({ contextKey = '', autoKey = '', allClasses = false, materials = [], lastGuideId = '' } = {}) {
  if (contextKey === 'none') return null;
  if (allClasses) {
    // A guide the fallback picked while a class was chosen does not follow the student to All classes.
    return autoKey && contextKey === autoKey ? { key: '', auto: false } : null;
  }
  if (materials.some(item => item.key === contextKey)) return null;
  const last = lastGuideId && materials.some(item => item.key === `guide:${lastGuideId}`) ? `guide:${lastGuideId}` : '';
  return { key: last || materials[0]?.key || '', auto: true };
}

// The material fields of a /chat request, and its class. A guide or note goes by its id (the server reads it); files
// and a captured page by their title (and url). No material sends none of them, and with All classes no class_id
// either; a picked class sends the class; "organize" sends the destination class.
export function chatMaterialFields(material, { scopeClassId = '', needsTargetClass = false, targetClassId = '' } = {}) {
  return {
    ...(material?.kind === 'guide' ? { guide_id: material.id } : {}),
    ...(material?.kind === 'note' ? { note_id: material.id } : {}),
    ...(['attachment', 'browser'].includes(material?.kind) ? { context_title: material.title } : {}),
    ...(material?.kind === 'browser' && material.url ? { context_url: material.url } : {}),
    class_id: needsTargetClass ? targetClassId : scopeClassId || material?.folder_id || undefined,
  };
}

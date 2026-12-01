// A Tutor button that builds (an offer from backend routers/chat.py tool_reply, or a study plan's "Build the Learn
// set") names the exact material it was offered for: { key: 'guide' | 'note' | 'attachment' | 'browser', id, title,
// hash }. The press re-picks that guide or note, and sends its tool (with the hash, which the server checks again)
// only while the material selected is still that one (review F6b round 4).

const same = (a, b) => String(a ?? '').trim() === String(b ?? '').trim();

// The picker key the press selects: a guide or note by its id; an attachment or the side panel's page as they are.
export function pressKey(picked) {
  if (!picked?.key) return '';
  if (picked.key === 'guide' || picked.key === 'note') return picked.id ? `${picked.key}:${picked.id}` : '';
  return picked.key;
}

// Whether `material` (the one selected now, as lib/useTutorChat.js has it) is the one the button names.
export function sameMaterial(picked, material) {
  if (!picked) return true;  // a button that names no material (an older reply) is not checked here
  if (!material || material.kind !== picked.key || !same(material.title, picked.title)) return false;
  return picked.key === 'guide' || picked.key === 'note' ? same(material.id, picked.id) : true;
}

// Whether the button can still be pressed: its guide or note is still in the picker under the same name (the press
// picks it again), or its attachment or page is the one selected now.
export function stillOffered(picked, { materials = [], material = null } = {}) {
  if (!picked) return true;
  if (picked.key === 'guide' || picked.key === 'note') return materials.some(item => item.key === pressKey(picked) && sameMaterial(picked, item));
  return sameMaterial(picked, material);
}

// What a press adds to its /chat request: always its tool (and the tool it opens), so the server, never the model,
// answers it; the material's hash only while the material selected is the one the button names. A button saved before
// round 4 names no material, so it goes without a hash, and the server builds nothing and offers again for what is
// selected now (backend routers/chat.py _material_changed).
export function pressFields(pressed, material) {
  if (!pressed?.tool) return {};
  const hash = pressed.material && sameMaterial(pressed.material, material) ? pressed.material.hash : '';
  return { tool: pressed.tool, ...(hash ? { material_hash: hash } : {}), ...(pressed.open ? { open_tool: pressed.open } : {}) };
}

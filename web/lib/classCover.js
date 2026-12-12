import { apiFetch, authOnlyHeaders } from './api';
import { coverFor } from './coverDesign.mjs';
import { invalidateFolders } from './folders';

// A class's cover in Library's card view: a colour and subject icons (lib/coverDesign.mjs).

export async function pickIcons(name, titles = []) {
  try {
    const response = await fetch('/api/cover-icons', {
      method: 'POST',
      headers: { ...authOnlyHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, titles: titles.slice(0, 15) }),
    });
    const data = await response.json().catch(() => ({}));
    return Array.isArray(data.icons) && data.icons.length ? data.icons : null;
  } catch {
    return null;
  }
}

// `icon` is the class's own icon (lib/classIcon.mjs); left out, the class keeps picking one automatically.
export async function saveCover(folderId, { color, icons, icon }) {
  const body = { kind: 'design', color, icons, ...(icon ? { icon } : {}) };
  const data = await apiFetch(`/folders/${folderId}/cover`, { method: 'PUT', body: JSON.stringify(body) });
  if (data?.folder) invalidateFolders({ notify: false });
  return data?.folder ? { folder: data.folder } : { error: data?.detail || 'Cover not saved' };
}

export async function removeCover(folderId) {
  const data = await apiFetch(`/folders/${folderId}/cover`, { method: 'DELETE' });
  if (data?.folder) invalidateFolders({ notify: false });
  return data?.folder ? { folder: data.folder } : { error: data?.detail || 'Cover not removed' };
}

// A class without a saved cover gets AI-picked icons in its colour, kept for next time.
export async function designCover(folder, titles) {
  const first = coverFor(folder, titles);
  const icons = (await pickIcons(folder.name, titles)) || first.icons;
  const cover = { kind: 'design', color: first.color, icons };
  await saveCover(folder.id, cover);
  return cover;
}

// Change a class's icon: an icon key, or 'letters', or null to go back to the automatic pick. The cover's colour and
// icons stay as they are (a class with no saved cover gets the one it shows now, so nothing on the page changes).
export async function saveClassIcon(folder, icon, titles = []) {
  const current = coverFor(folder, titles);
  return saveCover(folder.id, { color: current.color, icons: current.icons, icon: icon || undefined });
}

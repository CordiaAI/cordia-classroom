import { classLabel } from './classLabel.js';
import { classInitials } from './classInitials.mjs';
import { chosenIcon, classIconFor } from './classIcon.mjs';
import { coverFor } from './coverDesign.mjs';

// Classes: every class, by what the sidebar shows (course code, else name), each with its cover colour, its subject
// icon (lib/classIcon.mjs: the student's choice, else picked from the code and name; null shows the letters) and the
// two letters it carries when it has no icon (lib/classInitials.mjs).
export function sidebarClasses(folders) {
  return (folders || []).map(folder => {
    const { title, code } = classLabel(folder.name);
    return {
      id: folder.id, name: title || 'Class', code: code || title || 'Class', tone: (coverFor(folder).color % 8) + 1,
      icon: classIconFor({ code, name: title || folder.name, chosen: chosenIcon(folder) }),
      initials: classInitials(code, title || folder.name) || 'CL',
    };
  }).sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
}

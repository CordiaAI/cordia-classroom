// Which class the New sheet starts on. A class page (/folder/<id>) or a class-scoped chat on /home
// (the picker or the chat's own class) defaults the sheet's Class to that class; anywhere else it is None.
// The student can still change the select, and a class they do not own is never defaulted to.

// The class id in a /folder/<id> path, or ''.
export function classFromPath(pathname) {
  const match = /^\/folder\/([^/?#]+)\/?$/.exec(String(pathname || ''));
  if (!match) return '';
  try { return decodeURIComponent(match[1]); } catch { return ''; }
}

// An explicit class (a "New in this class" button) wins; else the page's class; else the chat scope.
export function defaultSheetClass({ explicit = '', pathname = '', scope = '' } = {}) {
  return String(explicit || classFromPath(pathname) || scope || '');
}

// Keep a class only when it is one of the student's own classes.
export function ownedClass(classId, classes = []) {
  const id = String(classId || '');
  return id && (classes || []).some(item => String(item.id) === id) ? id : '';
}

// The class a chat on /home is scoped to, set by pages/home.js while it is mounted.
let scopeClass = '';
export function setSheetScopeClass(classId) { scopeClass = String(classId || ''); }
export function getSheetScopeClass() { return scopeClass; }

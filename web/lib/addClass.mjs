// The Add class form's rules (components/AddClass.js), pure so they are tested in Node
// (web/tests/add-class.test.mjs).
//
// POST /classes still needs a school for a course code (backend/routers/classes.py add_class: 400
// "Pick a school"). If the API ever takes a code alone, set this to false: Add enables on a code and
// the hint never shows.
export const SCHOOL_REQUIRED_FOR_CODE = true;

export const SCHOOL_HINT = 'Choose a school to add this class';

// { canSubmit, hint } for what the form holds. `withName` is the Library's form, where a name alone
// makes a private class. `hasSchool` is a picked school or typed school text.
export function addClassState({ code = '', name = '', hasSchool = false, withName = false, busy = false } = {}) {
  const hasCode = Boolean(String(code).trim());
  const hasName = withName && Boolean(String(name).trim());
  const missingSchool = hasCode && SCHOOL_REQUIRED_FOR_CODE && !hasSchool;
  return {
    canSubmit: !busy && (hasCode || hasName) && !missingSchool,
    hint: missingSchool ? SCHOOL_HINT : '',
  };
}

// The suggestion whose name is the typed school (ignoring case and spacing), else null.
export function exactSchool(items, text) {
  const norm = value => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const wanted = norm(text);
  return wanted ? (items || []).find(item => norm(item?.name) === wanted) || null : null;
}

// The list under the School field: existing schools that match the search, then, only when what was
// typed is not exactly one of them, an explicit "Add new school: <name>" the student must choose.
// Nothing here ever creates a school; a hand-typed one is sent only after that choice.
export function schoolOptions(items, text) {
  const typed = String(text || '').trim().replace(/\s+/g, ' ');
  const existing = items || [];
  const addNew = typed.length >= 2 && !exactSchool(existing, typed) ? { label: 'Add new school: ' + typed, name: typed } : null;
  return { existing, addNew };
}

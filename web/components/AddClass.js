import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { apiFetch, apiErrorMessage } from '../lib/api';
import { invalidateFolders } from '../lib/folders';
import { addClassState, schoolOptions } from '../lib/addClass.mjs';

const ICON = { size: 20, strokeWidth: 1.75, 'aria-hidden': true };

function useSuggest(path, query, enabled) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    if (!enabled) { setItems([]); return undefined; }
    const timer = setTimeout(async () => {
      const data = await apiFetch(path(query));
      setItems(data?.schools || data?.classes || []);
    }, 200);
    return () => clearTimeout(timer);
  }, [query, enabled]);
  return items;
}

// Add a class: a name, plus an optional school and course code (autocompleted from the class
// database). The code is what joins the shared class sets, so a Library class and a shared
// class are the same thing. With `folderId`, an existing Library class gains its code.
export default function AddClass({ onAdded, onCancel, folderId = '', withName = false }) {
  const [name, setName] = useState('');
  const [schoolText, setSchoolText] = useState('');
  const [school, setSchool] = useState(null); // an existing school (picked, or resolved for this student)
  const [newSchool, setNewSchool] = useState(''); // a hand-typed school the student chose to add
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const codeRef = useRef(null);
  const schoolTouched = useRef(false);
  // Suggestions show only while their field has focus, so they never sit over Add.
  const [listFor, setListFor] = useState(null);
  const fieldFocus = key => ({ onFocus: () => setListFor(key), onBlur: event => { if (!event.currentTarget.contains(event.relatedTarget)) setListFor(null); } });
  const keepFocus = { onMouseDown: event => event.preventDefault() };
  const schools = useSuggest(q => '/classes/schools?q=' + encodeURIComponent(q), schoolText, !school && !newSchool && schoolText.trim().length >= 2);
  const catalog = useSuggest(q => `/classes/catalog?school_id=${school?.id}&q=${encodeURIComponent(q)}`, code, Boolean(school?.id) && code.trim().length >= 1);

  // The server finds the student's existing school (email domain, then their profile school's name or
  // aliases; GET /schools/resolve-mine) and never creates one. No match: the student searches the list.
  // Typing or picking always wins over a late answer.
  useEffect(() => {
    let alive = true;
    apiFetch('/schools/resolve-mine').then(data => {
      if (!alive || schoolTouched.current || !data?.school?.school_id) return;
      setSchool({ id: data.school.school_id, name: data.school.name });
    }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const options = schoolOptions(schools, schoolText);
  const chooseSchool = item => { schoolTouched.current = true; setNewSchool(''); setSchool(item); codeRef.current?.focus(); };
  const chooseNew = name => { schoolTouched.current = true; setSchool(null); setNewSchool(name); setSchoolText(name); codeRef.current?.focus(); };

  async function submit(event, picked) {
    event?.preventDefault();
    const value = picked?.code || code;
    if (busy || !(value.trim() || (withName && name.trim()))) return;
    if (value.trim() && !addClassState({ code: value, hasSchool: Boolean(school || newSchool) }).canSubmit) return;
    setBusy(true);
    setError('');
    if (!value.trim()) {
      // Just a name: a private Library class with no shared sets.
      const data = await apiFetch('/folders', { method: 'POST', body: JSON.stringify({ name: name.trim() }) });
      setBusy(false);
      if (data?.folder) { invalidateFolders(); onAdded({ folder: data.folder }); }
      else setError(apiErrorMessage(data?.detail, 'Class not created.'));
      return;
    }
    const where = school?.id ? { school_id: school.id } : { school_name: newSchool };
    const data = await apiFetch('/classes', {
      method: 'POST',
      body: JSON.stringify({ ...where, code: value, name: name.trim(), ...(folderId ? { folder_id: folderId } : {}) }),
    });
    setBusy(false);
    if (data?.class) {
      invalidateFolders();
      onAdded({ class: data.class, folder: data.folder || null });
    } else setError(apiErrorMessage(data?.detail, 'Use a course code like MGT 300'));
  }

  const form = addClassState({ code, name, withName, busy, hasSchool: Boolean(school || newSchool) });

  return (
    <>
    <form className={'c-card cls-add' + (withName ? ' cls-add--named' : '')} onSubmit={submit}>
      {withName && (
        <label className="c-field cls-field">
          <span>Name</span>
          <input className="c-input" value={name} onChange={event => setName(event.target.value)} placeholder="Biology" autoComplete="off" autoFocus />
        </label>
      )}
      <label className="c-field cls-field" {...fieldFocus('school')}>
        <span>School</span>
        <input className="c-input" value={school ? school.name : schoolText} onChange={event => { schoolTouched.current = true; setSchool(null); setNewSchool(''); setSchoolText(event.target.value); }} autoComplete="off" autoFocus={!withName} />
        {listFor === 'school' && !school && !newSchool && (options.existing.length > 0 || options.addNew) && (
          <ul className="c-menu cls-suggest" role="listbox" aria-label="Schools" {...keepFocus}>
            {options.existing.map(item => <li key={item.id}><button type="button" role="option" aria-selected="false" onClick={() => chooseSchool(item)}>{item.name}</button></li>)}
            {options.addNew && <li><button type="button" role="option" aria-selected="false" className="cls-new-school" onClick={() => chooseNew(options.addNew.name)}>{options.addNew.label}</button></li>}
          </ul>
        )}
      </label>
      <label className="c-field cls-field" {...fieldFocus('code')}>
        <span>Course code{withName ? ' (optional)' : ''}</span>
        <input ref={codeRef} className="c-input" value={code} onChange={event => setCode(event.target.value)} placeholder="MGT 300" autoComplete="off" />
        {listFor === 'code' && catalog.length > 0 && (
          <ul className="c-menu cls-suggest" role="listbox" aria-label="Classes" {...keepFocus}>
            {catalog.map(item => <li key={item.id}><button type="button" role="option" aria-selected="false" onClick={event => submit(event, item)}><strong>{item.code}</strong>{item.name && <span className="c-meta">{item.name}</span>}</button></li>)}
          </ul>
        )}
      </label>
      <div className="cls-add-actions">
        <button type="submit" className="c-btn c-btn--primary" disabled={!form.canSubmit} aria-describedby={form.hint && !error ? 'cls-add-hint' : undefined}>Add</button>
        <button type="button" className="c-icon-btn" onClick={onCancel} aria-label="Cancel"><X {...ICON} /></button>
      </div>
      {newSchool && !error && <p className="cls-hint c-meta" role="status">New school: {newSchool} will be added.</p>}
      {form.hint && !error && <p className="cls-hint c-meta" id="cls-add-hint" role="status">{form.hint}</p>}
      {error && <p className="cls-error" role="alert">{error}</p>}
    </form>
      <style jsx global>{`
        /* Fields keep their own width (school ~320px, code ~200px) and sit inline with Add; the box pads evenly. */
        .cls-add { position: relative; z-index: 5; display: grid; grid-template-columns: minmax(0, 320px) minmax(0, 200px) auto; justify-content: start; align-items: end; column-gap: 12px; row-gap: 12px; padding: 16px; }
        .cls-add--named { grid-template-columns: minmax(0, 240px) minmax(0, 320px) minmax(0, 200px) auto; }
        .cls-field { position: relative; min-width: 0; }
        .cls-add .c-input { border-color: var(--control-edge); }
        .cls-hint { grid-column: 1 / -1; margin: 0; }
        .cls-suggest { position: absolute; top: 100%; left: 0; right: 0; z-index: 30; margin-top: 4px; padding: 4px; list-style: none; max-height: 264px; overflow-y: auto; background: var(--canvas) !important; -webkit-backdrop-filter: none !important; backdrop-filter: none !important; }
        .cls-suggest button { display: flex; align-items: baseline; gap: 8px; width: 100%; min-height: 44px; padding: 0 12px; border: 0; border-radius: 12px; background: none; color: var(--ink); font: 500 0.9375rem/1.3 var(--font-sans); text-align: left; cursor: pointer; }
        .cls-suggest button:hover, .cls-suggest button:focus-visible { background: var(--lift-pane); box-shadow: var(--lg-highlight); }
        .cls-add-actions { display: flex; gap: 4px; }
        .cls-error { grid-column: 1 / -1; margin: 0; color: var(--error); font: 600 0.9375rem/1.4 var(--font-sans); }
        /* Phones stack the fields, so the suggestions push Add down instead of covering it. */
        @media (max-width: 767px) { .cls-add, .cls-add--named { grid-template-columns: minmax(0, 1fr); justify-content: stretch; } .cls-suggest { position: static; } }
      `}</style>
    </>
  );
}


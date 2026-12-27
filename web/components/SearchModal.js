import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import BodyPortal from './BodyPortal';
import { useRouter } from 'next/router';
import { ArrowRight, BookOpen, CalendarDays, Compass, Globe, Layers, Library, Mic, NotebookPen, Palette, Search, Settings, X } from 'lucide-react';
import { matchesMakeItYours, openMakeItYours } from '../lib/makeItYours.mjs';
import { featureRows } from '../lib/appFeatures.mjs';
import { openNewSheet } from '../lib/newSheet';
import { openEditSidebar } from '../lib/navItems.mjs';
import { shellFlag, usePhoneShell } from '../lib/useNewShell';
import { CLASSROOMS_ON } from '../lib/featureFlags';
import { apiFetch } from '../lib/api';
import { onStudentReset } from '../lib/browserStore.mjs';
import { supabaseRest } from '../lib/serverCopies';
import { actionableRow, ownedGuideIds, screenList, searchRows, uniqueRows } from '../lib/searchResults.mjs';
import { discoverGuides, publicSetRows } from '../lib/discover';
import VerifiedBadge from './VerifiedBadge';

function plain(html) {
  return String(html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

let cache = null; // { guides, notes }: the last copy loaded, shown while Search loads a fresh one
// Another account never sees this one's titles (re-review 5, M-2): the copy goes on sign-out and on an account change.
onStudentReset(() => { cache = null; });
export const searchCacheSnapshot = () => cache; // tests (tests/qa/privacy-check.cjs)

const JUMPS = [
  { key: 'j-library', kind: 'jump', icon: Library, title: 'Library', href: '/library' },
  { key: 'j-calendar', kind: 'jump', icon: CalendarDays, title: 'Calendar', href: '/calendar' },
  { key: 'j-settings', kind: 'jump', icon: Settings, title: 'Settings', href: '/settings' },
];
// "theme", "make it yours", "dark mode", "appearance" and the like open the Make it yours sheet. It is listed after the
// student's own matches (and before public sets), so a class word that is also a setting word never pushes them down.
const MAKE_IT_YOURS = { key: 's-make-it-yours', kind: 'setting', icon: Palette, title: 'Make it yours', meta: 'Theme, colours, font, text size, light or dark', sheet: true };
// Public sets asked for: more than the three shown, so the student's own sets can be left out and three still show.
const PUBLIC_ASK = 6;

// The sidebar's Search button (the desktop rail's, or the phone top bar's: whichever is showing).
// ⌘K / Ctrl K: one search over study guides, flashcards, notes and lectures, then the top public
// sets from everyone (Discover) and a link to see them all on /explore.
// A glass search pill with the results in their own glass bubble 8px under it.
// instant: opened from the keyboard, so it shows on the next frame with no fade or rise (DESIGN-SPEC 6.1).
export default function SearchModal({ onClose, instant = false }) {
  const phone = usePhoneShell() === true;
  const router = useRouter();
  const shell = shellFlag(); // Edit sidebar is listed only with the new shell: its sidebar, or a phone's menu
  const [query, setQuery] = useState('');
  // The last answer, with the query it was for: another query's rows are never read as this one's.
  // found is null when the older search answered (the migration behind the shared one is not applied yet).
  const [answer, setAnswer] = useState({ q: '', found: null, guideHits: [] });
  const [library, setLibrary] = useState(cache);
  // Public sets come with the query they were asked for: another query's sets never show under this one.
  const [publicHits, setPublicHits] = useState({ q: '', guides: [] });
  // The query whose own search could not be reached. "Nothing of yours matches" is only said after an answer.
  const [failed, setFailed] = useState('');
  const [retries, setRetries] = useState(0);
  const [active, setActive] = useState(0);
  // How the active row was reached: 'auto' (the top row Enter would open), 'keys' (arrows: the focus ring and a
  // full-strength icon) or 'pointer' (a hover: the inner glass, never the ring, DESIGN-SPEC 6.1).
  const [how, setHow] = useState('auto');
  // Enter pressed while the search was still out: the query it waits for.
  const enterRef = useRef('');
  const inputRef = useRef(null);
  const paletteRef = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const debounceRef = useRef(null);
  const askRef = useRef(0); // the newest search; an older one that answers late is dropped
  // What Search was opened from: focus goes back there when it closes, and a sheet opened from here hands focus back there.
  const openerRef = useRef(typeof document !== 'undefined' ? document.activeElement : null);
  const handedOffRef = useRef(false);
  // The field is focused the moment Search opens, so the pill shows the focus ring only when the
  // keyboard brings focus back to it (Shift Tab from the close button); the caret marks it otherwise.
  const tabbedRef = useRef(false);
  const [ringed, setRinged] = useState(false);

  useEffect(() => {
    inputRef.current?.focus();
    // Loaded again each time Search opens (the last copy shows meanwhile); a failed load keeps what it had.
    Promise.all([apiFetch('/guides?limit=100'), apiFetch('/smart_notes')]).then(([guides, notes]) => {
      if (!Array.isArray(guides?.guides) && !Array.isArray(notes?.notes)) return;
      cache = { guides: guides?.guides || cache?.guides || [], notes: notes?.notes || cache?.notes || [] };
      setLibrary(cache);
    });
    return () => {
      if (handedOffRef.current) return;
      let opener = openerRef.current;
      const usable = el => el && el !== document.body && el.isConnected && typeof el.focus === 'function';
      if (!usable(opener)) return;
      // Only when nothing else took focus (a link that navigates moves it on by itself).
      if (!document.activeElement || document.activeElement === document.body || document.activeElement === inputRef.current) opener.focus({ preventScroll: true });
    };
  }, []);

  // Escape closes from anywhere in the dialog, and Tab stays between the field and the buttons: the
  // dialog is modal, so focus never reaches the page behind it. A mouse press clears the keyboard ring.
  useEffect(() => {
    function onKey(event) {
      tabbedRef.current = event.key === 'Tab';
      if (event.key === 'Escape' && !event.isComposing) { event.stopPropagation(); closeRef.current(); return; }
      if (event.key !== 'Tab') return;
      const box = paletteRef.current;
      const stops = box ? [...box.querySelectorAll('input, button')].filter(el => !el.disabled && el.getClientRects().length) : [];
      if (!stops.length) return;
      const first = stops[0];
      const last = stops[stops.length - 1];
      const at = document.activeElement;
      // The palette is the top dialog: no other dialog's Tab trap runs after it.
      if (!box.contains(at)) { event.preventDefault(); event.stopPropagation(); (event.shiftKey ? last : first).focus(); }
      else if (event.shiftKey && at === first) { event.preventDefault(); event.stopPropagation(); last.focus(); }
      else if (!event.shiftKey && at === last) { event.preventDefault(); event.stopPropagation(); first.focus(); }
    }
    const onPointer = () => { tabbedRef.current = false; };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    return () => { document.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onPointer, true); };
  }, []);

  useEffect(() => {
    clearTimeout(debounceRef.current);
    const q = query.trim();
    const ask = ++askRef.current;
    const current = () => ask === askRef.current;
    setFailed('');
    if (!q) { setAnswer({ q: '', found: null, guideHits: [] }); setPublicHits({ q: '', guides: [] }); return; }
    debounceRef.current = setTimeout(async () => {
      // Public sets are a bonus: if Discover can't be reached they are left out, and nothing else changes.
      if (q.length >= 2) {
        discoverGuides({ q, limit: PUBLIC_ASK })
          .then(data => { if (current()) setPublicHits({ q, guides: Array.isArray(data?.guides) ? data.guides : [] }); })
          .catch(() => { if (current()) setPublicHits({ q, guides: [] }); });
      } else setPublicHits({ q, guides: [] });
      const shared = await supabaseRest()('/rest/v1/rpc/search_my_materials', { method: 'POST', body: { search: q.slice(0, 500), max_results: 24 } }).catch(() => null);
      if (!current()) return;
      if (shared?.ok && Array.isArray(shared.data)) { setAnswer({ q, found: searchRows(shared.data), guideHits: [] }); return; }
      const data = await apiFetch('/search?q=' + encodeURIComponent(q)).catch(() => null);
      if (!current()) return;
      // No answer at all is not "no matches": Search says it could not be reached and lists nothing of the last query's.
      if (!Array.isArray(data?.results)) { setFailed(q); return; }
      setAnswer({ q, found: null, guideHits: data.results });
    }, 200);
  }, [query, retries]);

  const q = query.trim();
  // The rows for each state the query can be in. Which of them the palette shows, and which Enter may open, is
  // decided in one place: screenList (lib/searchResults.mjs).
  const lists = useMemo(() => {
    const lower = q.toLowerCase();
    const recentRows = (library?.guides || []).slice(0, 5).map(guide => ({ key: 'g' + guide.id, kind: 'recent', id: guide.id, title: guide.title, href: '/guide/' + guide.id }));
    const recentNotes = (library?.notes || []).slice(0, 2).map(note => ({ key: 'n' + note.id, kind: 'recent', icon: NotebookPen, title: note.title || 'Untitled', href: '/smartnotes?id=' + note.id }));
    const recent = uniqueRows([...recentRows, ...recentNotes, ...JUMPS]);
    if (!q) return { recent, answered: [], publicOnly: [] };
    const settings = [...(matchesMakeItYours(q) ? [MAKE_IT_YOURS] : []), ...featureRows(q, { classrooms: CLASSROOMS_ON, sidebar: shell })];
    const publicGuides = publicHits.q === q ? publicHits.guides : [];
    // Every guide in the library is the student's own, so none of them shows again under Public sets.
    const publicFor = rows => publicSetRows(publicGuides, q, ownedGuideIds(library?.guides, rows));
    const publicRows = publicFor([]);
    const publicOnly = publicRows.some(row => row.kind === 'public') ? publicRows : [];
    if (answer.q !== q) return { recent, answered: [], publicOnly };
    if (answer.found) return { recent, answered: uniqueRows([...answer.found, ...settings, ...publicFor(answer.found)]), publicOnly };
    const guides = answer.guideHits.slice(0, 6).map(hit => ({ key: 'g' + hit.id, kind: 'guide', id: hit.id, title: hit.title, href: '/guide/' + hit.id }));
    const cards = [];
    for (const guide of library?.guides || []) {
      (guide.flashcards || []).forEach((card, index) => {
        if (cards.length < 6 && `${card.front} ${card.back}`.toLowerCase().includes(lower)) {
          cards.push({ key: `c${guide.id}:${index}`, kind: 'card', id: guide.id, title: card.front, meta: guide.title, href: `/flashcards/study?guideId=${guide.id}` });
        }
      });
    }
    const notes = (library?.notes || [])
      .filter(note => `${note.title} ${plain(note.content)}`.toLowerCase().includes(lower))
      .slice(0, 6)
      .map(note => ({ key: 'n' + note.id, kind: 'note', title: note.title || 'Untitled', href: '/smartnotes?id=' + note.id }));
    return { recent, answered: uniqueRows([...guides, ...cards, ...notes, ...settings, ...publicFor([...guides, ...cards])]), publicOnly };
  }, [q, answer, library, publicHits, shell]);

  const list = screenList({ q, answerQ: answer.q, failedQ: failed, recent: lists.recent, answered: lists.answered, publicOnly: lists.publicOnly });
  const results = list.rows;
  const unreachable = list.state === 'unreachable';
  const searching = list.state === 'searching';
  // While a search is out no row shows (another query's rows never do): the bubble keeps the height it had, so it
  // does not collapse to the status line and grow again when the answer lands.
  const bubbleRef = useRef(null);
  const reservedRef = useRef(0);
  useLayoutEffect(() => { if (!searching) reservedRef.current = bubbleRef.current?.offsetHeight || 0; });
  const optionId = index => `c-search-option-${index}`;

  // A new query, or its answer, starts at the top row.
  useEffect(() => setActive(0), [q, list.state, results.length]);
  useEffect(() => {
    if (how === 'keys') document.getElementById(optionId(active))?.scrollIntoView?.({ block: 'nearest' });
  }, [active, how]);

  function go(result) {
    if (result.sheet) handedOffRef.current = true;
    onClose();
    if (result.record) { openNewSheet('record'); return; }
    if (result.sheet) { openMakeItYours(openerRef.current); return; }
    if (result.sidebar) { openEditSidebar(); return; }
    router.push(result.href);
  }

  // Enter pressed while the search was out opens the top row of that query's answer, once it lands.
  useEffect(() => {
    if (!enterRef.current) return;
    if (enterRef.current !== q || unreachable) { enterRef.current = ''; return; }
    if (list.state !== 'answered') return;
    enterRef.current = '';
    const top = actionableRow(list, 0);
    if (top) go(top);
  });

  function changeQuery(value) {
    enterRef.current = '';
    setHow('auto');
    setActive(0);
    setQuery(value);
  }

  function retry(event) {
    setFailed('');
    setRetries(count => count + 1);
    // Pressed from the keyboard (a click with no pointer): the pill takes the focus ring, as after Shift Tab.
    if (event?.detail === 0) tabbedRef.current = true;
    inputRef.current?.focus();
    if (event?.detail === 0) setRinged(true);
  }

  function onKeyDown(event) {
    if (event.nativeEvent?.isComposing) return;
    if (!list.belongs) {
      // The list on screen is another query's: arrows move nothing, and Enter waits for this query's answer.
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') event.preventDefault();
      if (event.key === 'Enter' && q) { event.preventDefault(); enterRef.current = q; }
      return;
    }
    if (event.key === 'ArrowDown') { event.preventDefault(); setHow('keys'); setActive(index => Math.min(results.length - 1, index + 1)); }
    if (event.key === 'ArrowUp') { event.preventDefault(); setHow('keys'); setActive(index => Math.max(0, index - 1)); }
    if (event.key === 'Enter') {
      const row = actionableRow(list, active);
      if (row) go(row);
    }
  }

  const ICON = { feature: ArrowRight, setting: Settings, guide: BookOpen, card: Layers, note: NotebookPen, lecture: Mic, recent: BookOpen, jump: ArrowRight, public: Globe, explore: Compass };
  const GROUP = { feature: 'Features', setting: 'Settings', guide: 'Guides', card: 'Cards', note: 'Notes', lecture: 'Lectures', recent: 'Recent', jump: 'Go to', public: 'Public sets', explore: '' };
  // Public sets are other people's: only the student's own rows (and the recent list) mean something was found.
  const ownCount = results.filter(result => !['explore', 'setting', 'feature', 'public'].includes(result.kind)).length;
  const status = unreachable ? "Search isn't reachable." : q && !ownCount ? (searching ? 'Searching' : 'Nothing of yours matches') : '';
  // Rows sit in groups by kind; "See all in Discover" belongs with the public sets above it.
  const groups = [];
  results.forEach((result, index) => {
    const last = groups[groups.length - 1];
    const key = result.kind === 'explore' && last?.key === 'public' ? 'public' : result.kind;
    if (last?.key === key) last.items.push({ result, index });
    else groups.push({ key, items: [{ result, index }] });
  });

  return (
    <BodyPortal>
    <div className={'c-scrim c-search-scrim' + (instant ? ' is-instant' : '')} onClick={onClose}>
      <div
        ref={paletteRef} className="c-search-palette" role="dialog" aria-modal="true" aria-label="Search" onClick={event => event.stopPropagation()}
        // A press on anything that is not the field or a button (a group heading, the gap between rows) must not
        // move focus to the page; the field keeps it.
        onMouseDown={event => { if (!event.target.closest('input, button')) event.preventDefault(); }}
      >
        <div className={'search-pill' + (ringed ? ' is-ringed' : '')}>
          <Search size={20} strokeWidth={1.75} aria-hidden="true" />
          <label className="sr-only" htmlFor="c-search-input">Search</label>
          <input
            id="c-search-input" ref={inputRef} className="search-input" type="search" placeholder={phone ? 'Guides, cards, notes, lectures' : 'Search guides, cards, notes and lectures'}
            value={query} onChange={event => changeQuery(event.target.value)} onKeyDown={onKeyDown}
            onFocus={() => setRinged(tabbedRef.current)} onBlur={() => setRinged(false)}
            role="combobox" aria-expanded={results.length > 0} aria-controls="c-search-results" aria-autocomplete="list"
            aria-activedescendant={list.belongs && results[active] ? optionId(active) : undefined} autoComplete="off" spellCheck={false}
          />
          <button type="button" className="c-icon-btn search-close" onClick={onClose} aria-label="Close search">
            <kbd className="search-esc">esc</kbd>
            <X className="search-x" size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        <div ref={bubbleRef} className="search-bubble" hidden={!results.length && !status} style={searching && reservedRef.current ? { minHeight: reservedRef.current } : undefined}>
          {status && (
            <div className={'c-meta c-search-none' + (unreachable ? ' has-retry' : '')}>
              <span role="status" aria-live="polite">{status}</span>
              {unreachable && <button type="button" className="c-btn c-btn--quiet search-retry" onClick={retry}>Retry</button>}
            </div>
          )}
          <div id="c-search-results" className="search-list" role="listbox" aria-label="Results" aria-busy={searching || undefined}>
            {groups.map((group, groupIndex) => {
              const label = GROUP[group.key];
              const labelId = `c-search-group-${groupIndex}`;
              return (
                <div key={group.key + ':' + group.items[0].result.key} role="group" aria-labelledby={label ? labelId : undefined} aria-label={label ? undefined : 'More'}>
                  {label && <div id={labelId} className="c-meta c-search-group">{label}</div>}
                  {group.items.map(({ result, index }) => {
                    const Icon = result.icon || ICON[result.kind];
                    return (
                      <div
                        key={result.key} id={optionId(index)} role="option" aria-selected={list.belongs && index === active}
                        className={'c-search-hit' + (list.belongs && index === active ? ' is-active' + (how === 'keys' ? ' is-keys' : how === 'pointer' ? ' is-pointer' : '') : '')}
                        onClick={() => { const row = actionableRow(list, index); if (row) go(row); }}
                        onMouseMove={() => { if (list.belongs && (index !== active || how !== 'pointer')) { setActive(index); setHow('pointer'); } }}
                      >
                        <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
                        <span className="c-truncate">{result.title}</span>
                        {result.verified && <VerifiedBadge />}
                        {result.meta && <span className="c-meta c-truncate">{result.meta}</span>}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <style jsx>{`
        /* Over a dimmed page: a glass pill holding the field, and the results in a separate glass
           bubble 8px under it. Both are the spec's glass (2.3): sheen over the strong fill, the frost,
           the soft inner highlight and hairline (the glass shadow), and the rim as a 1px border. Solid
           glass, reduced transparency and Paper & Clay turn the same tokens opaque and flat. */
        .c-search-scrim { place-items: start center; padding-top: 14vh; background: var(--scrim-strong); }
        .c-search-palette { display: grid; gap: 8px; width: min(640px, 100%); animation: c-rise 220ms var(--ease); }
        .search-pill, .search-bubble {
          position: relative; isolation: isolate;
          background: var(--glass-sheen), var(--glass-fill-strong);
          border: 1px solid; border-color: var(--glass-rim-border);
          -webkit-backdrop-filter: var(--glass-blur); backdrop-filter: var(--glass-blur);
          box-shadow: var(--pane-float-shadow);
        }
        .search-pill { display: flex; align-items: center; gap: 12px; min-height: 60px; padding: 0 8px 0 20px; border-radius: var(--r-pill); color: var(--muted); }
        .search-bubble { border-radius: var(--r-panel); overflow: hidden; }
        .search-bubble[hidden] { display: none; }
        .search-input { flex: 1; min-width: 0; height: 58px; margin: 0; padding: 0; border: 0; background: transparent; color: var(--ink); font: 500 1.0625rem/1.4 var(--font-sans); outline: none; box-shadow: none; -webkit-appearance: none; appearance: none; }
        .search-input:focus, .search-input:focus-visible { outline: none; border: 0; box-shadow: none; }
        /* The pill is the field's box, so it takes the app's focus ring (system.css: 2px --focus-ring, 2px
           out) when the keyboard moves focus back into it. */
        .search-pill.is-ringed { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
        .search-input::placeholder { color: var(--muted); }
        .search-input::-webkit-search-cancel-button { display: none; }
        /* A glass circle (.c-icon-btn) holding "esc", or an X on a phone; the ::after keeps the 44px hit area. */
        .search-close { position: relative; color: var(--muted); }
        .search-close::after { content: ''; position: absolute; inset: -3px; border-radius: 50%; }
        .search-esc { font: 600 0.8125rem/1 var(--font-sans); color: var(--muted); }
        .search-close :global(.search-x) { display: none; }
        .c-search-scrim.is-instant, .c-search-scrim.is-instant .c-search-palette { animation: none; }
        .search-list { list-style: none; margin: 0; padding: 8px; max-height: min(60vh, 520px); overflow: auto; overscroll-behavior: contain; }
        .search-list:empty { display: none; }
        .search-list[aria-busy="true"]:empty { display: block; padding: 0; }
        .c-search-group { padding: 10px 12px 4px; }
        .c-search-hit { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 44px; padding: 0 12px; border-radius: var(--r-input); background: transparent; color: var(--ink); font: 600 0.9375rem/1.5 var(--font-sans); text-align: left; cursor: pointer; }
        /* The icon rests muted; a hover only moves the active row and leaves it so, the arrow keys bring it to full ink. */
        .c-search-hit > :global(svg) { flex: none; color: var(--muted); }
        .c-search-hit.is-keys > :global(svg) { color: var(--ink); }
        /* The active row (the one Enter opens): the app's focus ring, 2px inside the row, 3:1 or better on the glass in
           every look. A row the pointer is on is not focused: it takes the inner glass instead (DESIGN-SPEC 6.1). */
        .c-search-hit.is-active { box-shadow: inset 0 0 0 2px var(--focus-ring); }
        .c-search-hit.is-active.is-pointer { background: var(--glass-inner); box-shadow: var(--glass-inner-shadow); }
        /* The title gives way first; a short meta ("Studied by 7") stays whole. */
        .c-search-hit > :global(.c-truncate:not(.c-meta)) { flex: 0 1 auto; min-width: 0; }
        .c-search-hit :global(.c-meta) { flex: none; margin-left: auto; max-width: 45%; }
        .c-search-none { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0; padding: 16px 20px; }
        .c-search-none.has-retry { padding: 6px 8px 6px 20px; }
        .search-retry { flex: none; }
        .c-search-none + .search-list { padding-top: 0; }
        @media (max-width: 767px) {
          .c-search-scrim { place-items: start stretch; padding: calc(12px + env(safe-area-inset-top, 0px)) 12px 12px; }
          .c-search-palette { width: 100%; }
          .search-pill { min-height: 56px; padding-left: 16px; }
          .search-input { height: 54px; }
          .search-list { max-height: calc(100dvh - 56px - 8px - 24px - env(safe-area-inset-top, 0px) - 18px); }
          .search-esc { display: none; }
          .search-close :global(.search-x) { display: block; }
        }
        @media (prefers-reduced-motion: reduce) { .c-search-palette { animation: none; } }
      `}</style>
    </div>
    </BodyPortal>
  );
}

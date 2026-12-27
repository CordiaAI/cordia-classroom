import { useEffect, useMemo, useRef, useState } from 'react';
import { LoadingArea, Reveal, useLoadGate } from '../components/CordiaLoader';
import { closeClass } from '../lib/physics/classcard.mjs';
import { useIsoLayoutEffect } from '../lib/physics/useMover';
import DuplicateBanner from '../components/DuplicateBanner';
import { GUIDES_CHANGED } from '../lib/duplicates';
import { useGuideJobs } from '../lib/guideJobs';
import Link from 'next/link';
import { useRouter } from 'next/router';
import {
  ArrowUp, ArrowUpDown, ArrowUpRight, AudioLines, BookOpen, ChevronDown, FileText, FolderInput, FolderPlus, ImageIcon, Layers, Mic, NotebookPen, Pencil, PencilRuler, Plus, Search, Star, Target, Trash2, X,
} from 'lucide-react';
import { apiErrorMessage, apiFetch } from '../lib/api';
import { useRequireAuth } from '../lib/auth';
import { dueCount } from '../lib/studyQueue';
import { listLectures } from '../lib/lectures';
import { useUndoDelete } from '../lib/undoDelete';
import { sayKept, toasts } from '../lib/toasts';
import { GUIDES_ORGANIZED, NO_CLASS, createLocalChanges, movedMessage, moveAndReport, moveGuide, offerMoveUndo, removeClass, takeNotice } from '../lib/guideActions';
import ProgressRing from '../components/ProgressRing';
import LiquidIcon from '../components/LiquidIcon';
import ProgressButton from '../components/ProgressButton';
import { carryRow } from '../lib/physics/carry.mjs';
import Menu from '../components/Menu';
import ConfirmDialog from '../components/ConfirmDialog';
import AddClass from '../components/AddClass';
import LectureList from '../components/LectureList';
import { openNewSheet } from '../lib/newSheet';
import { walkthroughEvent } from '../lib/walkthrough';
import { classLabel } from '../lib/classLabel';
import { loadFolders } from '../lib/folders';
import { handOffUpload, readPracticeFile } from '../lib/practiceUpload';
import { UPLOAD_ACCEPT } from '../lib/uploadTypes.mjs';
import ClassCard from '../components/ClassCard';
import ClassCoverSheet from '../components/ClassCoverSheet';
import { designCover } from '../lib/classCover';
import { useListView } from '../lib/listView';
import ViewToggle from '../components/ViewToggle';
import ToolPicker from '../components/ToolPicker';
import useScrollerTabs from '../lib/useScrollerTabs';
import { LIBRARY_PICKS, libraryPick } from '../lib/shellTools.mjs';
import { ClassSetList, SECTIONS, SavedGuides, SectionTabs, VisibilityNote } from '../components/LibrarySections';
import ClassroomList from '../components/ClassroomList';
import SegmentedControl from '../components/SegmentedControl';
import { studentSet } from '../lib/browserStore.mjs';
import { crisisMark, mayLeave } from '../lib/crisisStay.mjs';

const SORTS = [
  { key: 'recent', label: 'Newest' },
  { key: 'title', label: 'A-Z' },
  { key: 'progress', label: 'Progress' },
];

// One list of everything, filtered by kind. Old ?tab= links land on the matching filter.
const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'guides', label: 'Guides' },
  { key: 'learn', label: 'Learn' },
  { key: 'lectures', label: 'Lectures' },
  { key: 'flashcards', label: 'Flashcards' },
  { key: 'practice', label: 'Practice' },
  { key: 'starred', label: 'Starred' },
];
// Notes live in guides now, so old Notes links show them all.
// Items in no class (was "Unfiled"): one name on every page.
const MISC = NO_CLASS;
const TAB_ALIASES = { cards: 'flashcards', classes: 'all', notes: 'all' };
const ICONS = { guide: BookOpen, note: NotebookPen, lecture: AudioLines, practice: PencilRuler, learn: Target };

// A guide's Learn progress for its Library row: "4 of 9 mastered", or not started.
function learnLabel(guide) {
  const levels = Object.values(guide?.flashcard_progress?.learn?.levels || {});
  const mastered = levels.filter(entry => Number(entry?.l) === 3).length;
  return levels.length ? `${mastered} mastered so far` : 'Not started';
}

function shortDate(value) {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return '';
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

export default function LibraryPage() {
  const router = useRouter();
  const { ready } = useRequireAuth();
  // From a class page's tools (?for=learn&class=<id>, and so on): the Library picks a set for that tool,
  // with its own heading and only that list (lib/shellTools.mjs LIBRARY_PICKS).
  const pick = libraryPick(router.query);
  const asked = String(router.query.tab || router.query.filter || 'all');
  const filter = pick ? LIBRARY_PICKS[pick].filter : FILTERS.some(item => item.key === asked) ? asked : TAB_ALIASES[asked] || 'all';
  const filtersRef = useScrollerTabs(filter);
  // Mine · Saved · Class sets. Mine is everything you made, as before.
  const section = pick ? 'mine' : SECTIONS.some(item => item.key !== 'mine' && item.key === String(router.query.section)) ? String(router.query.section) : 'mine';
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [folders, setFolders] = useState([]);
  const [sharedClasses, setSharedClasses] = useState([]);
  const [guides, setGuides] = useState([]);
  const [notes, setNotes] = useState([]);
  const [lectures, setLectures] = useState([]);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('recent');
  const [closed, setClosed] = useState(() => new Set());
  // Sections closed while a filter or search is on: kept apart from the saved ones, and cleared
  // when the filter or search changes so new results are never hidden in a closed section.
  const [narrowClosed, setNarrowClosed] = useState(() => new Set());
  const [addingClass, setAddingClass] = useState(false);
  const [addingLecture, setAddingLecture] = useState(false);
  const [renaming, setRenaming] = useState(null); // { id, value }
  const [dragId, setDragId] = useState(null);
  const [dropId, setDropId] = useState(null);
  const [miscOpen, setMiscOpen] = useState(false); // card view: the Miscellaneous card's items showing
  const gate = useLoadGate(!loading || Boolean(loadError));
  // Toasts go through the app's one host (lib/toasts.js): a message, a failure, an Undo. This page keeps no toast state.
  const [confirm, setConfirm] = useState(null);
  // Rows (classes that open in place) or cards (a card per class with its cover; items as tiles).
  const [view, chooseView] = useListView();
  const [coverFor, setCoverFor] = useState(null); // the folder whose cover is being changed
  const [designingId, setDesigningId] = useState(null);
  const triedCovers = useRef(new Set());
  // Moves and deletes made while the list was loading must survive that load's answer (see loadData).
  const local = useRef(createLocalChanges());
  const loadSeq = useRef(0);
  // A row by its key (kind:id), and its way in for the keyboard: the ⋯, else the row's link.
  const rowFocus = key => {
    const row = key ? document.querySelector(`.library [data-row="${CSS.escape(key)}"]`) : null;
    return row?.querySelector('[aria-haspopup="menu"]') || row?.querySelector('a, button') || null;
  };
  const { hidden, remove } = useUndoDelete({
    source: 'library',
    // The server deleted it: it leaves this page's lists too (they are not read again), with its note if it took one.
    onDeleted: item => {
      const ids = [item.id, ...(item.also || []).map(path => path.split('/').pop())];
      local.current.removed(ids);
      setGuides(current => current.filter(guide => !ids.includes(guide.id)));
      setNotes(current => current.filter(note => !ids.includes(note.id)));
    },
    // It did not go through (or only part did): the host says why; read the lists again so they show what is there.
    onFailed: () => loadData({ quiet: true }),
  });

  // Delete with Undo, from a row's ⋯: the row goes at once and focus goes to the host's Undo button, so the keyboard
  // reaches it inside its window. A newer Undo anywhere sends this one and the became-final line names it. When the
  // Undo leaves with focus on it: Undo brings focus back to the row that came back; its window ending, to the row
  // after the deleted one, never the page's top.
  function deleteRow(item, payload) {
    const key = item.kind + ':' + item.id;
    const row = document.querySelector(`.library [data-row="${CSS.escape(key)}"]`);
    const next = [row?.nextElementSibling, row?.previousElementSibling].find(element => element?.dataset?.row)?.dataset.row || '';
    remove({ ...payload, row: key, next }, {
      focusAfter: why => (why === 'undone' ? rowFocus(key) : rowFocus(next) || document.querySelector('.library .lib-row [aria-haspopup="menu"], .library .lib-row a')),
    });
  }

  // Practice from a file that isn't in Library: read it here, then open the workspace on it.
  const practiceFileRef = useRef(null);
  const [readingFile, setReadingFile] = useState(false);
  async function practiceFromFile(file) {
    if (!file) return;
    setReadingFile(true);
    const since = crisisMark();
    try {
      const upload = await readPracticeFile(file);
      if (!await mayLeave(since)) { sayKept('Your file is ready. Choose it again to practice.'); return; }
      handOffUpload(upload);
      router.push('/practice');
    } catch (error) {
      toasts.problem(error.message || 'This file could not be read.');
    } finally {
      setReadingFile(false);
      if (practiceFileRef.current) practiceFileRef.current.value = '';
    }
  }

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('cordiaClosedClasses') || '[]');
      if (Array.isArray(saved)) setClosed(new Set(saved));
    } catch {}
  }, []);

  // The titles inside a class, which its cover's icons are picked from.
  function classTitles(folderId) {
    return [...guides, ...lectures, ...notes].filter(item => item.folder_id === folderId).map(item => item.title);
  }

  // In card view every class shows a cover at once (its colour and keyword icons); one class at
  // a time, a quick AI call picks better icons from its material and the cover is kept.
  useEffect(() => {
    if (view !== 'cards' || loading || designingId) return;
    const folder = folders.find(item => item.cover?.kind !== 'design' && !triedCovers.current.has(item.id));
    if (!folder) return;
    triedCovers.current.add(folder.id);
    setDesigningId(folder.id);
    designCover(folder, classTitles(folder.id))
      .then(cover => setFolders(current => current.map(item => (item.id === folder.id ? { ...item, cover } : item))))
      .catch(() => {})
      .finally(() => setDesigningId(null));
  }, [view, loading, designingId, folders, guides, lectures, notes]);

  useEffect(() => { if (ready) loadData(); }, [ready]);

  // The notes editor's "Delete note" lands here, so the delete gets the same Undo as guides.
  useEffect(() => {
    const id = String(router.query.delete || '');
    if (loading || !id) return;
    const note = notes.find(item => item.id === id);
    if (note) remove({ id, title: note.title, path: '/smart_notes/' + id });
    router.replace('/library?filter=notes', undefined, { shallow: true });
  }, [loading, router.query.delete]);

  useEffect(() => { setNarrowClosed(new Set()); }, [filter, query]);

  // A class deleted from its own page lands here: say what was left undone.
  useEffect(() => { const carried = takeNotice(); if (carried) toasts.problem(carried); }, []);

  // A merge or restore (from the banner, the bell or a set page) changes the list. It is read again behind the
  // page: the list stays (rows keep their keys), so an open ⋯ menu and focus are not lost to a blank list.
  useEffect(() => {
    const reload = () => loadData({ quiet: true });
    window.addEventListener(GUIDES_CHANGED, reload);
    return () => window.removeEventListener(GUIDES_CHANGED, reload);
  }, []);

  // Coming back from a class: its page draws in to its card (lib/physics/classcard.mjs), once, when the cards are there.
  const cards = useRef(null);
  const drawnBack = useRef(false);
  useIsoLayoutEffect(() => {
    if (drawnBack.current || !cards.current) return;
    drawnBack.current = true;
    closeClass(cards.current);
  });

  // A guide was moved or deleted from the Tutor or another page: read the lists again behind this one.
  // Moves and deletes made here (source 'library') are already in the lists, so they cost no reload.
  useEffect(() => {
    const reload = event => { if (event.detail?.source !== 'library') loadData({ quiet: true }); };
    window.addEventListener(GUIDES_ORGANIZED, reload);
    return () => window.removeEventListener(GUIDES_ORGANIZED, reload);
  }, []);

  // A guide made in the background is ready: it takes its place in the list behind the page.
  const madeKey = useGuideJobs().filter(job => job.status === 'done').map(job => job.guideId).join(',');
  const madeSeen = useRef(madeKey);
  useEffect(() => {
    if (madeKey === madeSeen.current) return;
    const added = madeKey.length > madeSeen.current.length;
    madeSeen.current = madeKey;
    if (added && ready) loadData({ quiet: true });
  }, [madeKey, ready]);

  // How many reads of the lists are out: the page says aria-busy meanwhile (assistive tech and the browser checks
  // wait on it rather than on a fixed time).
  const [reading, setReading] = useState(0);
  async function loadData(options) {
    setReading(count => count + 1);
    try { await readLists(options); } finally { setReading(count => count - 1); }
  }
  async function readLists({ quiet = false } = {}) {
    // quiet: read again behind the page that is showing (no loader), after something failed or changed.
    if (!quiet) setLoading(true);
    setLoadError('');
    const mine = ++loadSeq.current;
    local.current.begin();
    const [foldersData, guidesData, notesData, lectureData, classData] = await Promise.all([
      loadFolders(), apiFetch('/guides?fields=summary&limit=500'), apiFetch('/smart_notes'), listLectures().catch(() => null), apiFetch('/classes'),
    ]);
    // A newer load was started while this one was out: its answer is the one to show.
    if (mine !== loadSeq.current) return;
    const failure = [foldersData, guidesData].find(data => !data || data.detail);
    if (failure) setLoadError(apiErrorMessage(failure?.detail, 'Your library could not be loaded.'));
    if (Array.isArray(foldersData?.folders)) setFolders(foldersData.folders);
    // What was moved or deleted here since this load began is newer than its answer.
    if (Array.isArray(guidesData?.guides)) setGuides(local.current.apply(guidesData.guides));
    // Notes already moved into a guide show as that guide.
    const moved = new Set((guidesData?.guides || []).map(guide => guide.source_type).filter(type => String(type || '').startsWith('note:')).map(type => type.slice(5)));
    setNotes(Array.isArray(notesData?.notes) ? local.current.apply(notesData.notes.filter(note => !moved.has(note.id))) : []);
    setLectures(Array.isArray(lectureData?.lectures) ? lectureData.lectures : []);
    setSharedClasses(Array.isArray(classData?.classes) ? classData.classes : []);
    setLoading(false);
  }

  function setSection(key) {
    router.replace(key === 'mine' ? '/library' : `/library?section=${key}`, undefined, { shallow: true });
  }

  function setFilter(key) {
    router.replace(key === 'all' ? '/library' : `/library?filter=${key}`, undefined, { shallow: true });
  }

  function toggleClass(id) {
    if (narrowed) {
      setNarrowClosed(current => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
      });
      return;
    }
    setClosed(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      studentSet('local', 'cordiaClosedClasses', JSON.stringify([...next]));
      return next;
    });
  }

  // The sidebar's "Add a class" (?add=class) opens the same sheet, then drops the parameter.
  useEffect(() => {
    if (router.query.add !== 'class') return;
    setAddingClass(true);
    const { add: _drop, ...rest } = router.query;
    router.replace({ pathname: router.pathname, query: rest }, undefined, { shallow: true });
  }, [router.query.add]);

  function classAdded({ folder }) {
    setAddingClass(false);
    if (folder) setFolders(current => [folder, ...current.filter(item => item.id !== folder.id)]);
    loadData();
  }

  function deleteClass(folder) {
    setConfirm({
      title: `Delete ${folder.name}?`,
      onConfirm: async () => {
        setConfirm(null);
        const result = await removeClass(folder, { source: 'library' });
        if (!result.ok) toasts.problem(result.message);
        loadData({ quiet: true });
      },
    });
  }

  async function toggleStar(guide) {
    setGuides(current => current.map(item => (item.id === guide.id ? { ...item, is_bookmarked: !item.is_bookmarked } : item)));
    const data = await apiFetch('/guides/' + guide.id + '/bookmark', { method: 'PATCH' });
    if (data && typeof data.is_bookmarked === 'boolean') {
      // The same answer changes nothing, so a long list isn't drawn again while the star is still filling.
      setGuides(current => (current.some(item => item.id === guide.id && item.is_bookmarked !== data.is_bookmarked) ? current.map(item => (item.id === guide.id ? { ...item, is_bookmarked: data.is_bookmarked } : item)) : current));
    }
  }

  async function moveItem(item, folderId) {
    if ((item.folderId || null) === folderId) return;
    const className = folderId ? classLabel(folders.find(folder => folder.id === folderId)?.name).title || 'class' : NO_CLASS;
    const from = item.folderId || null;
    let label = '';
    if (item.kind === 'guide') {
      const result = await moveAndReport((id, target) => moveGuide(id, target, { source: 'library' }), { id: item.id, folderId, className });
      if (!result.ok) {
        toasts.problem(result.message);
        // Gone, or into a class that is gone: the lists on this page are out of date.
        if (result.reload) loadData({ quiet: true });
        return;
      }
      label = result.message;
      local.current.moved(item.id, folderId);
      setGuides(current => current.map(guide => (guide.id === item.id ? { ...guide, folder_id: folderId } : guide)));
      // A shared guide that left its class went private: the named Undo puts back the class and the same share.
      if (result.unsharedFrom) {
        const key = 'guide:' + item.id;
        offerMoveUndo({ id: item.id, title: item.title, from, className, unsharedFrom: result.unsharedFrom,
          focusAfter: () => rowFocus(key),
          onBack: back => { if (back.ok) { local.current.moved(item.id, back.folderId); setGuides(current => current.map(guide => (guide.id === item.id ? { ...guide, folder_id: back.folderId } : guide))); } } });
        return;
      }
    } else if (item.kind === 'note') {
      const data = await apiFetch('/smart_notes/' + item.id, { method: 'PUT', body: JSON.stringify({ folder_id: folderId || '' }) });
      if (!data?.updated) { toasts.problem(apiErrorMessage(data?.detail, 'Note not moved.')); return; }
      local.current.moved(item.id, folderId);
      setNotes(current => current.map(note => (note.id === item.id ? { ...note, folder_id: folderId } : note)));
      label = movedMessage(className);
    } else return;
    toasts.say(label);
  }

  async function saveRename(event) {
    event?.preventDefault();
    const title = renaming?.value.trim();
    const id = renaming?.id;
    setRenaming(null);
    if (!title || !id) return;
    const data = await apiFetch('/guides/' + id + '/rename', { method: 'PATCH', body: JSON.stringify({ title }) });
    if (data?.title) setGuides(current => current.map(item => (item.id === id ? { ...item, title: data.title } : item)));
  }

  // Every guide, note and lecture as one kind of row, filtered, searched and sorted.
  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = [];
    if (['all', 'guides', 'starred'].includes(filter)) {
      guides.forEach(guide => rows.push({ kind: 'guide', id: guide.id, title: guide.title || 'Untitled guide', folderId: guide.folder_id, date: guide.created_at, href: '/guide/' + guide.id, progress: guide.read_progress, starred: Boolean(guide.is_bookmarked), guide }));
    }
    if (filter === 'learn') {
      guides.forEach(guide => rows.push({ kind: 'learn', id: guide.id, title: guide.title || 'Untitled guide', folderId: guide.folder_id, date: guide.created_at, href: '/learn/' + guide.id, meta: learnLabel(guide) }));
    }
    if (filter === 'practice') {
      guides.forEach(guide => rows.push({ kind: 'practice', id: guide.id, title: guide.title || 'Untitled guide', folderId: guide.folder_id, date: guide.created_at, href: '/practice/' + guide.id }));
    }
    if (filter === 'flashcards') {
      // The list summary carries each guide's card count and progress, enough for the due count.
      guides.filter(guide => Number(guide.flashcard_count) > 0).forEach(guide => rows.push({ kind: 'cards', id: guide.id, title: guide.title || 'Untitled guide', folderId: guide.folder_id, date: guide.created_at, href: '/flashcards/study?guideId=' + guide.id, due: dueCount(guide), total: guide.flashcard_count }));
    }
    if (filter === 'all') {
      // Older notes not yet moved into a guide; opening one moves it (pages/smartnotes.js).
      notes.forEach(note => rows.push({ kind: 'note', id: note.id, title: note.title || 'Untitled Notes', folderId: note.folder_id, date: note.updated_at || note.created_at, href: '/smartnotes?id=' + note.id }));
    }
    if (['all', 'lectures'].includes(filter)) {
      lectures.forEach(lecture => rows.push({ kind: 'lecture', id: lecture.id, title: lecture.title || 'Lecture', folderId: lecture.folder_id, date: lecture.lecture_date ? `${lecture.lecture_date}T12:00:00` : lecture.created_at, href: '/lecture/' + lecture.id }));
    }
    let list = rows.filter(row => !hidden.has(row.id));
    if (filter === 'starred') list = list.filter(row => row.starred);
    if (q) list = list.filter(row => row.title.toLowerCase().includes(q));
    if (sort === 'title') list.sort((a, b) => a.title.localeCompare(b.title));
    else if (sort === 'progress') list.sort((a, b) => (b.progress || 0) - (a.progress || 0));
    else list.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
    return list;
  }, [guides, notes, lectures, filter, query, sort, hidden]);

  if (!ready) return null;

  const folderIds = new Set(folders.map(folder => folder.id));
  const narrowed = Boolean(query.trim()) || filter !== 'all';
  const groups = folders
    .map(folder => ({ folder, list: items.filter(item => item.folderId === folder.id) }))
    .filter(group => !narrowed || group.list.length);
  const unfiled = items.filter(item => !item.folderId || !folderIds.has(item.folderId));
  // Shared classes joined without a Library class yet (older accounts) still get a link.
  const linkedClassIds = new Set(folders.map(folder => folder.class_id).filter(Boolean));
  const looseClasses = narrowed ? [] : sharedClasses.filter(item => !linkedClassIds.has(item.id));

  function dropProps(folderId) {
    return {
      'data-dropzone': '',
      onDragOver: event => { if (!dragId) return; event.preventDefault(); setDropId(folderId || 'none'); },
      onDragLeave: () => setDropId(current => (current === (folderId || 'none') ? null : current)),
      onDrop: event => {
        event.preventDefault();
        setDropId(null);
        const id = event.dataTransfer.getData('text/plain') || dragId;
        const item = items.find(row => row.id === id);
        if (item) moveItem(item, folderId);
      },
    };
  }

  function moveMenu(item) {
    return {
      label: 'Move to class',
      icon: FolderInput,
      items: [
        { label: NO_CLASS, current: !item.folderId, onSelect: () => moveItem(item, null) },
        ...folders.map(folder => ({ key: folder.id, label: classLabel(folder.name).title, meta: classLabel(folder.name).code, current: item.folderId === folder.id, onSelect: () => moveItem(item, folder.id) })),
      ],
    };
  }

  function row(item) {
    const editing = renaming?.id === item.id;
    const movable = item.kind === 'guide' || item.kind === 'note';
    const Icon = ICONS[item.kind];
    return (
      <li
        key={item.kind + item.id}
        data-row={item.kind + ':' + item.id}
        className={'lib-row' + (dragId === item.id ? ' is-dragging' : '')}
        draggable={movable && !editing}
        onDragStart={event => { carryRow(event, 'library'); setDragId(item.id); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', item.id); }}
        onDragEnd={() => { setDragId(null); setDropId(null); }}
      >
        {/* A guide shows how far it was read; one never opened shows its page icon, as the class page does. */}
        {item.kind === 'guide' && item.progress > 0 ? <ProgressRing value={item.progress} size={36} label={false} />
          : item.kind === 'guide' ? <span className="lib-kind"><FileText size={20} strokeWidth={1.75} aria-hidden="true" /></span>
          : item.kind === 'cards' ? <span className="lib-kind"><Layers size={20} strokeWidth={1.75} aria-hidden="true" /></span>
          : <span className="lib-kind"><Icon size={20} strokeWidth={1.75} aria-hidden="true" /></span>}
        {editing ? (
          <form className="lib-rename ig-main" onSubmit={saveRename}>
            <input className="c-input" value={renaming.value} onChange={event => setRenaming({ ...renaming, value: event.target.value })} onBlur={saveRename} onKeyDown={event => { if (event.key === 'Escape') setRenaming(null); }} aria-label="Guide title" autoFocus />
          </form>
        ) : (
          <Link href={item.href} className="lib-row-link ig-main" data-agent-target={`library.row:${item.kind}:${item.id}`}>
            <span className="lib-row-title c-truncate ig-title">{item.title}</span>
            <span className="c-meta">
              {item.kind === 'cards' ? (item.due ? `${item.due} due` : `${item.total} cards`) : [item.kind === 'note' ? 'Note' : item.kind === 'lecture' ? 'Lecture' : item.kind === 'practice' ? 'Problems with worked answers' : item.kind === 'learn' ? item.meta : '', shortDate(item.date)].filter(Boolean).join(' · ')}
            </span>
          </Link>
        )}
        {item.kind === 'cards' && <Link href={item.href} className="c-btn c-btn--secondary" data-agent-target={`library.study:${item.id}`}>Study</Link>}
        {item.kind === 'practice' && <Link href={item.href} className="c-btn c-btn--secondary" data-agent-target={`library.practice:${item.id}`} onClick={() => walkthroughEvent('practice-guide')}>Practice</Link>}
        {item.kind === 'learn' && <Link href={item.href} className="c-btn c-btn--secondary" data-agent-target={`library.learn:${item.id}`}>Learn</Link>}
        {item.kind === 'guide' && (
          <button type="button" className={'c-icon-btn c-star lib-star ig-star' + (item.starred ? ' is-on' : '')} onClick={() => toggleStar(item.guide)} data-agent-target={`library.star:${item.id}`} aria-pressed={item.starred} aria-label={item.starred ? 'Unstar' : 'Star'}>
            <LiquidIcon filled={item.starred} />
          </button>
        )}
        {item.kind === 'guide' && (
          <Menu
            label={`More for ${item.title}`}
            target={`library.more:${item.id}`}
            items={[
              { label: 'Rename', icon: Pencil, onSelect: () => setRenaming({ id: item.id, value: item.title }) },
              moveMenu(item),
              // A guide moved in from an old note takes that note with it (pages/smartnotes.js).
              { label: 'Delete', icon: Trash2, danger: true, wait: 'wait.delete', onSelect: () => deleteRow(item, { id: item.id, title: item.title, also: String(item.guide?.source_type || '').startsWith('note:') ? ['/smart_notes/' + item.guide.source_type.slice(5)] : [] }) },
            ]}
          />
        )}
        {item.kind === 'note' && (
          <Menu
            label={`More for ${item.title}`}
            target={`library.more:${item.id}`}
            items={[
              moveMenu(item),
              { label: 'Delete note', icon: Trash2, danger: true, wait: 'wait.delete', onSelect: () => deleteRow(item, { id: item.id, title: item.title, path: '/smart_notes/' + item.id }) },
            ]}
          />
        )}
      </li>
    );
  }

  function group({ id, name, list, folder }) {
    const open = narrowed ? !narrowClosed.has(id) : !closed.has(id);
    return (
      <section key={id} className={'c-card lib-group' + (dropId === id ? ' is-drop' : '')} {...dropProps(folder ? folder.id : null)} aria-label={name}>
        <div className="lib-group-head">
          <button type="button" className="c-icon-btn lib-group-toggle" onClick={() => toggleClass(id)} data-agent-target={`library.class-toggle:${id}`} aria-expanded={open} aria-label={open ? `Collapse ${name}` : `Expand ${name}`}>
            <ChevronDown size={20} strokeWidth={1.75} aria-hidden="true" className={open ? '' : 'is-closed'} />
          </button>
          {folder ? (
            <Link href={'/folder/' + folder.id} className="lib-group-name c-truncate" data-agent-target={`library.class:${folder.id}`}>{name}</Link>
          ) : <span className="lib-group-name c-truncate">{name}</span>}
          <span className="c-spacer" />
          <span className={'lib-group-count' + (list.length ? '' : ' is-empty')}>{list.length ? `${list.length} item${list.length === 1 ? '' : 's'}` : 'Empty'}</span>
          {folder && (
            <Menu
              label={`More for ${name}`}
              target={`library.class-more:${folder.id}`}
              items={[
                ...classMenu(folder),
              ]}
            />
          )}
        </div>
        {open && (list.length ? <ul className={'lib-list' + (view === 'cards' ? ' item-grid' : '')}>{list.map(row)}</ul> : <p className="c-meta lib-empty-group">Nothing here yet. Drag items in, or use Move to class.</p>)}
      </section>
    );
  }

  function classMenu(folder) {
    return [
      { label: 'Open class', icon: ArrowUpRight, onSelect: () => router.push('/folder/' + folder.id) },
      { label: 'Change cover', icon: ImageIcon, onSelect: () => setCoverFor(folder) },
      { label: 'Rename class', icon: Pencil, onSelect: () => router.push('/folder/' + folder.id + '?rename=1') },
      { label: 'Delete class', icon: Trash2, danger: true, wait: 'wait.delete', onSelect: () => deleteClass(folder) },
    ];
  }

  const primary = filter === 'lectures'
      ? <button type="button" className="c-btn c-btn--primary" data-spot="record-lecture" onClick={() => { walkthroughEvent('record-opened'); openNewSheet('record'); }}><Mic size={20} strokeWidth={1.75} aria-hidden="true" />Record lecture</button>
      : filter === 'flashcards'
        ? <button type="button" className="c-btn c-btn--primary" onClick={() => router.push('/create')}><Plus size={20} strokeWidth={1.75} aria-hidden="true" />Make cards</button>
      : filter === 'practice'
        ? <>
            <input ref={practiceFileRef} type="file" hidden accept={UPLOAD_ACCEPT} onChange={event => practiceFromFile(event.target.files?.[0])} />
            <ProgressButton upload busy={readingFile} busyLabel="Reading your file" onClick={() => practiceFileRef.current?.click()}><ArrowUp size={20} strokeWidth={2.1} aria-hidden="true" />Practice from a file</ProgressButton>
          </>
        : <button type="button" className="c-btn c-btn--primary" onClick={() => openNewSheet()} data-agent-target="library.new"><Plus size={20} strokeWidth={1.75} aria-hidden="true" />New</button>;

  if (gate === 'waiting' || gate === 'loader') return <LoadingArea phase={gate} label="Loading Library" />;
  return (
    <Reveal phase={gate}>
    <div className="c-page library" aria-busy={loading || reading > 0 ? 'true' : undefined}>
      <header className="c-page-head">
        <h1 className="c-title">{pick ? LIBRARY_PICKS[pick].title : 'Library'}</h1>
        <div className="c-row lib-head-actions">
          {filter === 'lectures' && <button type="button" className="c-btn c-btn--secondary" onClick={() => setAddingLecture(true)}><NotebookPen size={20} strokeWidth={1.75} aria-hidden="true" />Add notes</button>}
          {!pick && <button type="button" className="c-icon-btn lib-add-class-icon" onClick={() => setAddingClass(true)} aria-label="Add a class" data-agent-target="library.add-class-phone"><FolderPlus size={20} strokeWidth={1.75} aria-hidden="true" /></button>}
          {primary}
        </div>
      </header>

      {!pick && <SectionTabs section={section} onChange={setSection} />}
      {section !== 'mine' && (
        <div id={`lsec-panel-${section}`} role="tabpanel" aria-labelledby={`lsec-${section}`}>
          {section === 'saved' ? <SavedGuides onToast={toasts.say} /> : section === 'classrooms' ? <ClassroomList /> : <ClassSetList classes={sharedClasses} />}
        </div>
      )}
      {section === 'mine' && (
      <div id="lsec-panel-mine" role="tabpanel" aria-labelledby="lsec-mine" className="c-stack lib-mine">
      <VisibilityNote />
      <DuplicateBanner />
      {loadError && <div className="lib-error" role="alert"><span>{loadError}</span><button type="button" className="c-btn c-btn--secondary" onClick={loadData} data-agent-target="library.retry">Retry</button></div>}

      <div className="lib-tools">
        <label className="c-search">
          <Search size={20} strokeWidth={1.75} aria-hidden="true" />
          <span className="sr-only">Search your library</span>
          <input className="c-input" type="search" data-agent-target="library.search" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Escape' && query) { event.preventDefault(); setQuery(''); } }} placeholder="Search" />
          {query && <button type="button" className="c-search-clear" onClick={() => setQuery('')} aria-label="Clear search" data-agent-target="library.search-clear"><X size={18} strokeWidth={1.75} aria-hidden="true" /></button>}
        </label>
        {!pick && <ViewToggle view={view} onChange={chooseView} target="library.view" />}
        <Menu
          label={`Sort: ${SORTS.find(item => item.key === sort).label}`}
          target="library.sort"
          trigger={<ArrowUpDown size={20} strokeWidth={1.75} aria-hidden="true" />}
          items={SORTS.map(item => ({ label: item.label, current: item.key === sort, onSelect: () => setSort(item.key) }))}
        />
      </div>
      {!pick && <div className="c-row lib-filter-row">
        {/* The same segmented tabs as Settings and a class page. */}
        <SegmentedControl kind="tabs" label="Show" className="lib-filters" scroller innerRef={filtersRef}>
          {FILTERS.map(item => (
            <button key={item.key} type="button" role="tab" aria-selected={filter === item.key} className={filter === item.key ? 'is-active' : ''} onClick={() => setFilter(item.key)} data-agent-target={'library.filter.' + item.key}>
              {item.key === 'starred' && <Star size={16} strokeWidth={1.75} aria-hidden="true" />}{item.label}
            </button>
          ))}
        </SegmentedControl>
        <span className="c-spacer" />
        <button type="button" className="c-btn c-btn--quiet lib-add-class" onClick={() => setAddingClass(true)} data-agent-target="library.add-class"><FolderPlus size={20} strokeWidth={1.75} aria-hidden="true" />Add a class</button>
      </div>}

      {addingClass && <AddClass withName onCancel={() => setAddingClass(false)} onAdded={classAdded} />}
      {addingLecture && <LectureList folders={folders} adding onAddingChange={setAddingLecture} showList={false} />}

      {loading ? null : pick ? (
        <div data-spot={pick === 'practice' ? 'practice-picker' : undefined}>
          <ToolPicker tool={pick} guides={guides.filter(guide => !hidden.has(guide.id))} folders={folders} query={query} sort={sort} classId={String(router.query.class || '')} />
        </div>
      ) : (
        <div className="c-stack" data-spot={filter === 'practice' ? 'practice-picker' : undefined}>
          {view === 'cards' && !narrowed && (groups.length > 0 || looseClasses.length > 0 || unfiled.length > 0) && (
            <div className="lib-cards" ref={cards}>
              {groups.map(({ folder, list }) => (
                <ClassCard key={folder.id} folder={folder} name={folder.name} href={'/folder/' + folder.id} agentTarget={`library.class:${folder.id}`} count={list.length} titles={classTitles(folder.id)}
                  menuItems={classMenu(folder)} dropProps={dropProps(folder.id)} isDrop={dropId === folder.id} />
              ))}
              {looseClasses.map(item => <ClassCard key={item.id} name={`${item.code}${item.name ? `: ${item.name}` : ''}`} href={'/class/' + item.id} count={0} />)}
              {/* Items in no class: a class card like the rest (feedback 13), opening its items below. */}
              {unfiled.length > 0 && (
                <ClassCard name={MISC} count={unfiled.length} titles={unfiled.map(item => item.title)} onOpen={() => setMiscOpen(value => !value)} open={miscOpen} agentTarget={'library.misc'}
                  dropProps={dropProps(null)} isDrop={dropId === 'none'} />
              )}
            </div>
          )}
          {(view === 'rows' || narrowed) && groups.map(entry => group({ id: entry.folder.id, name: entry.folder.name, list: entry.list, folder: entry.folder }))}
          {view === 'rows' && looseClasses.map(item => (
            <Link key={item.id} href={'/class/' + item.id} className="c-card lib-loose">
              <span className="lib-group-name c-truncate">{item.code}{item.name ? ` ${item.name}` : ''}</span>
              <span className="c-meta">Class sets</span>
            </Link>
          ))}
          {((view === 'rows' || narrowed) ? (unfiled.length > 0 || !narrowed) : (miscOpen && unfiled.length > 0)) && group({ id: 'none', name: MISC, list: unfiled })}
          {narrowed && !items.length && <p className="c-meta lib-empty-group">{query.trim() ? '0 results' : 'Nothing here yet.'}</p>}
        </div>
      )}

      </div>
      )}

      {coverFor && (
        <ClassCoverSheet folder={coverFor} titles={classTitles(coverFor.id)} onClose={() => setCoverFor(null)}
          onSaved={folder => { setFolders(current => current.map(item => (item.id === folder.id ? { ...item, ...folder } : item))); setCoverFor(null); toasts.say('Cover saved'); }} />
      )}
      {confirm && <ConfirmDialog title={confirm.title} confirmLabel="Delete" onConfirm={confirm.onConfirm} onCancel={() => setConfirm(null)} />}

      <style jsx global>{`
        .library > *, .library .c-page-head, .lib-head-actions { min-width: 0; max-width: 100%; }
        .library .lib-error { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 12px 12px 18px; border-radius:var(--r-card); background: var(--error-bg); color: var(--error); font-weight:600; }
        .library .lib-tools { display: flex; align-items: center; gap: 8px; }
        .library .lib-add-class-icon { display: none; }
        .library .lib-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 16px; }
        @media (max-width: 767px) { .library .lib-add-class-icon { display: inline-grid; } }
        .library .lib-filter-row { flex-wrap: nowrap; min-width: 0; }
        /* Seven filters: on narrow screens they scroll inside their bar, never the page. */
        .library :global(.lib-filters) { max-width: 100%; min-width: 0; overflow-x: auto; scrollbar-width: none; }
        .library :global(.lib-filters)::-webkit-scrollbar { display: none; }
        .library :global(.lib-filters) button { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
        .library .lib-group { padding: 6px; }
        .library .lib-group.is-drop { border-color: var(--olive); box-shadow: 0 0 0 2px var(--olive); }
        .library .lib-group-head { display: flex; align-items: center; gap: 6px; min-height: 52px; padding-right: 12px; }
        .library .lib-group-toggle .lucide { transition: transform var(--dur) var(--ease); }
        .library .lib-group-toggle .is-closed { transform: rotate(-90deg); }
        .library .lib-group-name { min-width: 0; color: var(--ink); font:600 1.25rem/1.15 var(--font-sans); text-decoration: none; }
        .library a.lib-group-name:hover { color: var(--olive-ink); }
        .library .lib-group-count { flex: none; display: inline-flex; align-items: center; height: 28px; padding: 0 12px; border-radius: var(--r-pill); background: var(--olive-tint); color: var(--meter-ink); font: 600 0.8125rem/1 var(--font-sans); font-variant-numeric: tabular-nums; white-space: nowrap; }
        .library .lib-group-count.is-empty { background: transparent; color: var(--muted); font-weight: 500; }
        .library .lib-loose { display: flex; align-items: center; gap: 12px; padding: 16px 18px; text-decoration: none; }
        .library .lib-list { list-style: none; margin: 0; padding: 0; }
        .library .lib-list { display: grid; gap: 2px; }
        /* Rows are soft rounded tiles: a gentle tint on hover, no lines, edges, shadow or underline. */
        .library .lib-row { display: flex; align-items: center; gap: 12px; min-height: 60px; padding: 4px 12px; border: 0; border-radius: var(--r-row, 16px); }
        /* Rows on glass show the inner pane and stay put (DESIGN-SPEC 6.1). */
        @media (hover: hover) { .library .lib-list .lib-row:hover { border-color: transparent !important; border-radius: var(--r-input); box-shadow: var(--glass-inner-shadow) !important; background: var(--lift-pane); transform: none !important; } }
        .library .lib-list .lib-row:focus-within:has(:focus-visible) { border-color: transparent !important; border-radius: var(--r-input); box-shadow: var(--glass-inner-shadow) !important; background: var(--lift-pane); transform: none !important; }
        .library .lib-row.is-dragging { opacity: .5; }
        .library .lib-kind { display: grid; place-items: center; width: 36px; height: 36px; flex: 0 0 auto; border-radius: 50%; background: var(--olive-tint); color: var(--olive-ink); }
        .library .lib-row-link { display: flex; align-items: baseline; gap: 12px; flex: 1; min-width: 0; color: var(--ink); text-decoration: none; padding: 10px 0; }
        .library .lib-row-link:hover { text-decoration: none; }
        .library .lib-row-title { font:600 1.0625rem/1.15 var(--font-sans); min-width: 0; }
        .library .lib-rename { flex: 1; min-width: 0; }
        .library .lib-star.is-on { color: var(--meter-ink); }
        .library .lib-empty-group { padding: 8px 16px 14px; margin: 0; }
        @media (max-width: 767px) {
          /* Phones: the title takes the row's width and wraps to two lines instead of pushing the buttons off-screen. */
          .library .lib-row-link { flex-direction: column; align-items: stretch; gap: 2px; }
          .library .lib-row-title { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; line-height: 1.25; overflow-wrap: anywhere; }
          /* Phones: "Add a class" moves up beside New, so the filters get the whole row. */
          .library .lib-add-class { display: none; }
          .library .lib-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
        }
      `}</style>
    </div>
    </Reveal>
  );
}

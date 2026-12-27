import { useEffect, useRef, useState } from 'react';
import useShrinkWrap from '../../lib/useShrinkWrap';
import Head from 'next/head';
import { pageTitle } from '../../lib/pageTitle';
import CordiaLoader, { LoadingArea, Reveal, SectionLoader, useLoadGate } from '../../components/CordiaLoader';
import BodyPortal from '../../components/BodyPortal';
import CardPhoto from '../../components/CardPhoto';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { goBack, isToolOf } from '../../lib/navBack.mjs';
import {
  ArchiveRestore, ArrowLeft, Brain, Copy, Download, ExternalLink, FileText, FolderInput, GraduationCap, Layers, NotebookText, PencilRuler, Pencil, Play, Printer, RefreshCw, Stethoscope, SquarePen, Trash2, X,
} from 'lucide-react';
import { apiErrorMessage, apiFetch, authHeaders } from '../../lib/api';
import { useRequireAuth } from '../../lib/auth';
import { guideNotes, hasStudyNotes, isStudyGuideNotes, parseQAPairs } from '../../lib/formatters';
import useSessionTracker from '../../lib/useSessionTracker';
import GuideQuestion from '../../components/GuideQuestion';
import GuideQuestions from '../../components/GuideQuestions';
import { gotIndexes, progressAfter, questionKey } from '../../lib/guideQuestions.mjs';
import OutlineTopics from '../../components/OutlineTopics';
import { lineForQuestion, outlineTopics } from '../../lib/outlineTopics.mjs';
import OutlineEditor from '../../components/OutlineEditor';
import HighlightArea from '../../components/HighlightArea';
import SourcePane from '../../components/SourcePane';
import { fileNamesOnly, isPracticeSet, makesStudySetOnOpen, needsStudySet } from '../../lib/studySet.mjs';
import { makeStudySet as makeStudySetFor } from '../../lib/autoStudySet';
import { classLabel } from '../../lib/classLabel';
import Menu from '../../components/Menu';
import LiquidIcon from '../../components/LiquidIcon';
import ClassChip from '../../components/ClassChip';
import VisibilityChip from '../../components/VisibilityChip';
import ConfirmDialog from '../../components/ConfirmDialog';
import AddToClassroom from '../../components/AddToClassroom';
import { CLASSROOMS_ON } from '../../lib/featureFlags';
import PrintQuizSheet from '../../components/PrintQuizSheet';
import { useLearningStyle } from '../../lib/learningStyle';
import { rememberLastGuide } from '../../lib/userStore';
import { activeStep, walkthroughEvent } from '../../lib/walkthrough';
import { requestTip } from '../../lib/tips';
import { readUserValue, writeUserValue } from '../../lib/userStore';
import { exportToDocs, exportToNotion } from '../../lib/studyPlans';
import MergeSheet from '../../components/MergeSheet';
import { carryNotice, deleteGuide as deleteGuideRequest, moveGuide, offerMoveUndo } from '../../lib/guideActions';
import { toasts } from '../../lib/toasts';
import { isNursing, noteGuide } from '../../lib/guideInfo';
import { useNewShell } from '../../lib/useNewShell';
import GuideTabs from '../../components/GuideTabs';
import { dropCard, peelDone, peelInto } from '../../lib/physics/peel.mjs';
import { useIsoLayoutEffect } from '../../lib/physics/useMover';
import { crisisMark, mayLeave } from '../../lib/crisisStay.mjs';
import { GUIDE_TABS } from '../../lib/shellTools.mjs';
import { GUIDES_CHANGED, mergedInto, restoreMerged, useDuplicates } from '../../lib/duplicates';

// A file-name title (Chapter_12_Lecture_Notes) wraps after an underscore, not in the middle of a word.
function breakAfterUnderscores(title) {
  return String(title || '').split('_').flatMap((part, i, all) => (i < all.length - 1 ? [`${part}_`, <wbr key={i} />] : [part]));
}

// Whether opening this guide should write its outline: notes not yet in outline form, from material
// or (feedback 15) from the student's own or lecture notes once there are a few lines of them.
function outlineDue(guide) {
  if (isStudyGuideNotes(guide?.notes)) return false;
  if (String(guide?.study_guide || '').trim()) return true;
  return String(guide?.notes || '').replace(/<[^>]*>/g, ' ').replace(/[#>*\-\s]+/g, ' ').trim().length >= 40;
}

function ask(guideId, prompt, send = false) {
  window.dispatchEvent(new CustomEvent('cordia:tutor-prompt', { detail: { guideId, prompt, send } }));
}

// **term** in notes → bold.
function rich(text) {
  return String(text).split(/\*\*(.+?)\*\*/g).map((part, index) => (index % 2 ? <strong key={index}>{part}</strong> : part));
}

// The guide as Markdown: outline, questions and cards. Export downloads it; Save to Drive sends it.
function guideMarkdown(guide) {
  const pairs = parseQAPairs(guide.study_guide);
  const notes = guideNotes(guide);
  const lines = [`# ${guide.title}`, ''];
  if (hasStudyNotes(notes)) {
    lines.push('## Notes', '');
    if (notes.overview) lines.push(notes.overview, '');
    notes.sections.forEach(section => lines.push(...(section.heading ? [`### ${section.heading}`, ''] : []), ...section.points.flatMap(point => [`- ${point.text}`, ...point.sub.map(item => `  - ${item}`)]), ''));
    if (notes.keyPoints.length) lines.push('### Key points', '', ...notes.keyPoints.map(point => `- ${point}`), '');
  }
  lines.push('## Questions', '');
  pairs.forEach((pair, index) => lines.push(`### ${index + 1}. ${pair.question}`, '', pair.answer, ''));
  if (guide.flashcards?.length) lines.push('## Cards', '', ...guide.flashcards.map(card => `- **${card.front}** — ${card.back}`), '');
  return lines.join('\n');
}

function exportGuide(guide) {
  const blob = new Blob([guideMarkdown(guide)], { type: 'text/markdown' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${(guide.title || 'guide').replace(/[^\w\s-]/g, '').trim() || 'guide'}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function MakeCard({ front: initialFront, onSave, onClose }) {
  const [front, setFront] = useState(initialFront);
  const [back, setBack] = useState('');
  const [frontImage, setFrontImage] = useState('');
  const [frontImageDark, setFrontImageDark] = useState('');
  const [image, setImage] = useState('');
  const [imageDark, setImageDark] = useState('');
  const [photoError, setPhotoError] = useState('');
  const [saving, setSaving] = useState(false);
  // The highlighted words sail into the Front box (lib/physics/peel.mjs); typing there first just shows it.
  const frontBox = useRef(null);
  useIsoLayoutEffect(() => { peelInto(frontBox.current); }, []);
  return (
    <BodyPortal>
    <div className="c-scrim" onClick={onClose}>
      <form className="c-sheet make-card" role="dialog" aria-modal="true" aria-labelledby="make-card-title" onClick={event => event.stopPropagation()} onSubmit={async event => { event.preventDefault(); setSaving(true); await onSave({ front: front.trim(), back: back.trim(), ...(frontImage ? { front_image: frontImage } : {}), ...(frontImage && frontImageDark ? { front_image_dark: frontImageDark } : {}), ...(image ? { image } : {}), ...(image && imageDark ? { image_dark: imageDark } : {}) }); setSaving(false); }}>
        <header className="c-sheet-head">
          <h2 id="make-card-title" className="c-title">New card</h2>
          <button type="button" className="c-icon-btn" onClick={onClose} aria-label="Close"><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
        </header>
        <div className="c-field">
          <div className="make-card-label"><label htmlFor="make-card-front">Front</label><CardPhoto value={frontImage} dark={frontImageDark} onChange={(url, dark = '') => { setFrontImage(url); setFrontImageDark(dark); }} onError={setPhotoError} label="Add photo to front" side={front} other={back} /></div>
          <textarea ref={frontBox} id="make-card-front" className="c-input" onFocus={peelDone} value={front} onChange={event => setFront(event.target.value)} rows={3} />
        </div>
        <div className="c-field">
          <div className="make-card-label"><label htmlFor="make-card-back">Back</label><CardPhoto value={image} dark={imageDark} onChange={(url, dark = '') => { setImage(url); setImageDark(dark); }} onError={setPhotoError} label="Add photo to back" side={back} other={front} /></div>
          <textarea id="make-card-back" className="c-input" value={back} onChange={event => setBack(event.target.value)} rows={3} autoFocus />
        </div>
        {photoError && <p className="make-card-error" role="alert">{photoError}</p>}
        <div className="make-card-foot"><button type="submit" data-spot="card-save" className="c-btn c-btn--primary" disabled={saving || !front.trim() || !back.trim()}>{saving ? 'Saving…' : 'Save'}</button></div>
        <style jsx>{`
          .make-card { display: grid; gap: 16px; width: min(520px, 100%); }
          .make-card .c-sheet-head { margin-bottom: 0; }
          .make-card textarea { min-height: 88px; }
          .make-card-foot { display: flex; justify-content: flex-end; }
          .make-card-label { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; min-height: 48px; font:600 0.9375rem/1.5 var(--font-sans); }
          .make-card-error { margin: 0; color: var(--error); font-weight: 600; }
        `}</style>
      </form>
    </div>
    </BodyPortal>
  );
}

const GOT_GUIDES = 100; // how many guides keep their Got it marks on this device

export default function GuidePage() {
  const router = useRouter();
  const query = router.query;
  const id = router.query.id;
  const { ready } = useRequireAuth();
  useSessionTracker('read', id || null);
  const [guide, setGuide] = useState(null);
  const [loadError, setLoadError] = useState('');
  // The Outline is also where the student's notes live; bumping this refills it after a rewrite.
  const [notesVersion, setNotesVersion] = useState(0);
  const [making, setMaking] = useState(''); // '' | 'outline' | 'cards'
  const [classes, setClasses] = useState([]);
  useEffect(() => { apiFetch('/folders').then(data => setClasses(data?.folders || [])); }, []);
  // Every guide has outline notes: one without them gets them written the first time it opens.
  // The guide whose outline request has finished (written or not); until then a loader shows.
  const [notesTriedFor, setNotesTriedFor] = useState('');
  const notesAsked = useRef('');
  const [renaming, setRenaming] = useState(null);
  const [asked, setAsked] = useState(null); // { index, explain } the question shown over the outline; `show` counts its Show in outline presses
  const [gotKeys, setGotKeys] = useState([]); // the questions marked Got it, by questionKey
  useEffect(() => { setGotKeys((id && readUserValue('cordiaGotIt', {})?.[id]) || []); }, [id]);
  const [cardDraft, setCardDraft] = useState(null);
  const [inAir, setInAir] = useState(0); // a saved card still on its way to the tab
  const [sourceOpen, setSourceOpen] = useState(false); // the Source view beside the outline
  const sourceButton = useRef(null);
  const [opening, setOpening] = useState(''); // the study tab waiting on cards from the notes
  const studySetAsked = useRef('');
  const [studySetError, setStudySetError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Toasts go through the app's one host (lib/toasts.js): messages, the outline's Undo, and the Undo of a move that
  // made this guide private. The page keeps no toast state, so an Undo outlives it (it still works in Library).
  const [printing, setPrinting] = useState(false);
  const [sharing, setSharing] = useState(null);
  const [sharingToRoom, setSharingToRoom] = useState(false);
  const { learningStyle } = useLearningStyle();
  const gate = useLoadGate(Boolean(guide) || Boolean(loadError));
  const titleRef = useRef(null);
  useShrinkWrap(titleRef, [guide?.title, renaming === null, gate]);

  // ?find=<question> (from a missed quiz question): that question, over the outline.
  useEffect(() => {
    const wanted = typeof query.find === 'string' ? query.find.trim().toLowerCase() : '';
    if (!wanted || !guide) return;
    const index = parseQAPairs(guide.study_guide).findIndex(pair => pair.question.trim().toLowerCase() === wanted);
    if (index >= 0) setAsked({ index, explain: false });
  }, [query.find, guide?.id]);

  // Show in outline is over once the outline is written again: the new one opens where the student is.
  useEffect(() => { setAsked(current => (current?.show ? { ...current, show: 0 } : current)); }, [notesVersion, making]);

  // ?learn=1 opens Explain on the first question.
  useEffect(() => {
    if (query.learn !== '1' || !guide || !learningStyle?.enabled) return;
    setAsked(current => current || { index: 0, explain: true });
  }, [query.learn, guide?.id, learningStyle?.enabled]);

  useEffect(() => {
    if (ready && id) loadGuide();
  }, [ready, id]);

  // Duplicates: a line when this set looks like another one, and "Restore merged set" in the menu
  // for sets merged into this one in the last 30 days (lib/duplicates.js).
  const duplicates = useDuplicates();
  const dupPair = duplicates.pairs.find(pair => pair.keep.id === id || pair.merge.id === id);
  const dupOther = dupPair && (dupPair.keep.id === id ? dupPair.merge : dupPair.keep);
  const [merging, setMerging] = useState(null);
  const [merged, setMerged] = useState([]);
  useEffect(() => {
    if (!ready || !id) return undefined;
    let alive = true;
    const load = () => mergedInto(id).then(list => { if (alive) setMerged(list); });
    load();
    const onChange = () => { load(); loadGuide(); };
    window.addEventListener(GUIDES_CHANGED, onChange);
    return () => { alive = false; window.removeEventListener(GUIDES_CHANGED, onChange); };
  }, [ready, id]);

  async function restoreSet(backup) {
    try {
      const result = await restoreMerged(backup.id);
      toasts.say(`${result.title} is back in your Library`);
    } catch (caught) {
      toasts.problem(caught.message);
    }
  }

  // Got it: the question stays marked on this device, and the guide's progress (Library, Today) only ever grows.
  function markGot(index) {
    const all = parseQAPairs(guide.study_guide);
    const mark = questionKey(all[index].question);
    if (gotKeys.includes(mark)) return;
    const keys = [...gotKeys, mark];
    setGotKeys(keys);
    const { [id]: _, ...others } = readUserValue('cordiaGotIt', {}) || {};
    writeUserValue('cordiaGotIt', Object.fromEntries([...Object.entries(others), [id, keys]].slice(-GOT_GUIDES)));
    const before = guide.read_progress || 0;
    const progress = progressAfter(gotIndexes(keys, all).size, before, all.length);
    if (progress <= before) return;
    apiFetch('/guides/' + id + '/read-progress', { method: 'PATCH', body: JSON.stringify({ read_progress: progress }) });
    setGuide(current => ({ ...current, read_progress: progress }));
  }

  // The outline was written again: a named Undo in the host puts the one before it back (it was `before`).
  function offerOutlineUndo(guideId, title, before, verb) {
    // The Undo names the guide too ("Supply chains outline regenerated"): every Undo names its item.
    toasts.undo({ title: `${String(title || '').trim() || 'Untitled guide'} outline`, verb, ms: 8000, onUndo: () => undoRegenerate(guideId, title, before) });
  }

  // A guide without outline notes gets them written when it opens (once per visit); a loader shows
  // meanwhile. That includes lecture notes and guides that are only the student's notes (feedback
  // 15): their own words are the source, and Undo puts them back.
  useEffect(() => {
    if (!guide?.id || notesAsked.current === guide.id || !outlineDue(guide)) return;
    notesAsked.current = guide.id;
    const guideId = guide.id;
    const before = guide.notes || '';
    const ownNotes = !String(guide.study_guide || '').trim();
    fetch('/api/guide-notes', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ guide_id: guide.id }) })
      .then(response => (response.ok ? response.json() : null))
      .then(data => {
        if (!data?.notes) return;
        setGuide(current => (current && current.id === guideId ? { ...current, notes: data.notes } : current));
        setNotesVersion(value => value + 1);
        if (ownNotes && data.notes !== before) offerOutlineUndo(guideId, guide.title, before, 'written from your notes');
      })
      .catch(() => {})
      .finally(() => setNotesTriedFor(guideId));
  }, [guide?.id]);

  // The Tutor edited this guide's outline: load the new outline into the page.
  useEffect(() => {
    async function onUpdated(event) {
      if (event.detail?.guideId !== id) return;
      const data = await apiFetch('/guides/' + id);
      if (data?.guide) { setGuide(current => ({ ...current, notes: data.guide.notes })); setNotesVersion(value => value + 1); toasts.say('Outline updated'); }
    }
    window.addEventListener('cordia:outline-updated', onUpdated);
    return () => window.removeEventListener('cordia:outline-updated', onUpdated);
  }, [id]);

  // The first time a guide with an outline opens, a tip points out the highlight menu (Visualize, Make card, Ask).
  // Not when the link brought a question (?find=, ?learn=): that question has the screen.
  const outlined = outlineTopics(guide?.notes).length > 0;
  useEffect(() => { if (outlined && !query.find && !query.learn) requestTip('highlight'); }, [outlined, guide?.id]);

  // NCLEX practice appears only for nursing material, so say so the first time it does.
  const nursing = isNursing(guide);
  useEffect(() => { noteGuide(guide); }, [guide]);
  const shell = useNewShell();
  const [nclexNew, setNclexNew] = useState(false);
  useEffect(() => {
    if (!nursing || !guide?.id) return;
    const seen = readUserValue('cordiaNclexSeen', []) || [];
    if (seen.includes(guide.id)) return;
    setNclexNew(true);
    writeUserValue('cordiaNclexSeen', [...seen, guide.id].slice(-200));
  }, [nursing, guide?.id]);

  async function loadSharing() {
    const data = await apiFetch('/sharing/guides/' + id);
    setSharing(data && 'visibility' in data ? data : null);
  }

  // Visibility changes from the chip: keep the guide (and the class set state) in step.
  function onVisibility(result) {
    setGuide(current => ({ ...current, visibility: result.visibility, attribution: result.attribution, review_status: result.review_status, hold_reason: result.hold_reason }));
    loadSharing();
  }

  async function pullUpdate() {
    const data = await apiFetch(`/sharing/guides/${id}/update`, { method: 'POST' });
    if (data?.ok) { await loadGuide(); setSharing(current => ({ ...current, update_available: false })); toasts.say('Updated'); }
  }

  // A Canvas page that only links to its slides came in as just the file names: read the files.
  async function fetchCanvasFiles(guideId) {
    toasts.say('Getting the slides from Canvas…');
    const data = await apiFetch('/canvas/guides/' + guideId + '/refresh', { method: 'POST' });
    if (data?.refreshed && data.notes) {
      setGuide(current => (current && current.id === guideId ? { ...current, notes: data.notes } : current));
      setNotesVersion(value => value + 1);
      toasts.say('Slides added');
    } else toasts.problem("Couldn't read the slides from Canvas");
  }

  async function loadGuide() {
    setLoadError('');
    loadSharing();
    const data = await apiFetch('/guides/' + id);
    if (data?.guide) {
      setGuide(data.guide);
      if (data.guide.source_type === 'canvas_module' && fileNamesOnly(data.guide.notes)) fetchCanvasFiles(data.guide.id);
      rememberLastGuide({ id: data.guide.id, title: data.guide.title });
      walkthroughEvent('guide-open');
    } else {
      setLoadError(apiErrorMessage(data?.detail, 'This study guide could not be loaded.'));
    }
  }

  async function toggleStar() {
    setGuide(current => ({ ...current, is_bookmarked: !current.is_bookmarked }));
    const data = await apiFetch('/guides/' + id + '/bookmark', { method: 'PATCH' });
    if (data && typeof data.is_bookmarked === 'boolean') setGuide(current => ({ ...current, is_bookmarked: data.is_bookmarked }));
  }

  async function saveTitle(event) {
    event?.preventDefault();
    const title = renaming?.trim();
    setRenaming(null);
    if (!title || title === guide.title) return;
    const data = await apiFetch('/guides/' + id + '/rename', { method: 'PATCH', body: JSON.stringify({ title }) });
    if (data?.title) setGuide(current => ({ ...current, title: data.title }));
  }

  // The ⋯ menu's Add to class: file the guide in one of the student's classes (or none).
  // A formatted Google Doc, or a Notion page with each question as a toggle. Exporting again
  // replaces the last copy.
  async function sendTo(where) {
    const name = where === 'docs' ? 'Google Docs' : 'Notion';
    toasts.say(`Exporting to ${name}…`);
    const data = where === 'docs'
      ? await exportToDocs({ guideId: id, title: guide.title, markdown: guideMarkdown(guide) })
      : await exportToNotion({ guideId: id, title: guide.title, outline: guide.notes || '', pairs: parseQAPairs(guide.study_guide).map(pair => ({ question: pair.question, answer: pair.answer })) });
    if (data?.url) {
      toasts.say(`Exported to ${name}`);
      walkthroughEvent(where === 'docs' ? 'docs-exported' : 'notion-used');
      window.open(data.url, '_blank', 'noopener,noreferrer');
    } else toasts.problem(apiErrorMessage(data?.detail, `Couldn't export to ${name}.`) + (/connect/i.test(data?.detail || '') ? ` Connect ${name} in Settings › Connectors.` : ''));
  }

  // A copy in the student's Cordia folder in Google Drive; saving again replaces it.
  async function saveToDrive() {
    toasts.say('Saving to Drive…');
    const data = await apiFetch('/drive/save', {
      method: 'POST', timeoutMs: 60000,
      body: JSON.stringify({ guide_id: id, kind: 'guide', title: guide.title, content: guideMarkdown(guide) }),
    });
    if (data?.file_id) toasts.say(`Saved to Drive: Cordia / ${data.name}`);
    else toasts.problem(apiErrorMessage(data?.detail, "Couldn't save to Drive.") + (/connect/i.test(data?.detail || '') ? ' Connect Google Drive in Settings › Connectors.' : ''));
  }

  // Wrong choices that turned out to be another question's answer are replaced; the rest stay.
  async function refreshChoices() {
    toasts.say('Checking answer choices…');
    const data = await apiFetch('/quiz/' + id + '/refresh-choices', { method: 'POST', timeoutMs: 60000 });
    if (typeof data?.changed !== 'number') toasts.problem(apiErrorMessage(data?.detail, "Couldn't refresh the answer choices."));
    else if (data.changed) toasts.say(data.changed === 1 ? 'Answer choices refreshed on 1 question' : `Answer choices refreshed on ${data.changed} questions`);
    else if (data.flagged) toasts.problem("Some choices need replacing, but new ones couldn't be written. Try again later.");
    else toasts.say('Answer choices already check out');
  }

  async function moveToClass(folderId) {
    const from = guide?.folder_id || null;
    const result = await moveGuide(id, folderId);
    if (result.ok) {
      setGuide(current => ({ ...current, folder_id: folderId }));
      const name = classLabel(classes.find(item => item.id === folderId)?.name).title;
      const message = folderId ? `Added to ${name || 'class'}` : 'Removed from its class';
      // A shared guide filed in another class goes private (the server says which class it left): the host's named
      // Undo puts back the class and the same share, from this page or any page the student goes to next.
      if (result.unsharedFrom) {
        offerMoveUndo({ id, title: guide?.title || 'This guide', from, className: folderId ? name || 'class' : '', verb: folderId ? 'added to' : 'removed from its class', unsharedFrom: result.unsharedFrom,
          onBack: back => { if (back.ok) { setGuide(current => (current && current.id === id ? { ...current, folder_id: back.folderId } : current)); loadSharing(); } } });
      } else toasts.say(message);
      loadSharing();
    } else toasts.problem(result.message);
  }

  async function deleteGuide() {
    setConfirmDelete(false);
    // A guide moved in from an old note (pages/smartnotes.js) takes that note with it, or the note
    // would show in Library again and come back as a new guide when opened.
    const noteId = String(guide?.source_type || '').startsWith('note:') ? guide.source_type.slice(5) : '';
    const result = await deleteGuideRequest(id, noteId ? ['/smart_notes/' + noteId] : []);
    // Partly done (the guide is gone, its note is not): this page is for something that no longer exists,
    // so Library shows what is left, with the reason.
    if (result.partial) { carryNotice(result.message); router.push('/library'); return; }
    if (!result.ok) { toasts.problem(result.message); return; }
    router.push('/library');
  }

  async function saveCard(card) {
    const flashcards = [...(guide.flashcards || []), card];
    const data = await apiFetch('/guides/' + id, { method: 'PATCH', body: JSON.stringify({ title: guide.title, flashcards }) });
    if (data?.guide) {
      setGuide(current => ({ ...current, flashcards: data.guide.flashcards || flashcards }));
      // It drops into the Flashcards tab, which counts it when it lands.
      const added = () => toasts.say('Card added');
      const tab = document.querySelector('[data-agent-target="guide.tab.flashcards"]');
      // The message comes in over the tabs, so it waits until the tab has been seen to take the card.
      if (dropCard(document.querySelector('.make-card'), tab, card.front, () => { setInAir(0); setTimeout(added, 500); })) setInAir(1);
      else added();
      setCardDraft(null);
      walkthroughEvent('card-made');
    } else toasts.problem(apiErrorMessage(data?.detail, 'Card not saved.'));
  }

  // Notes the student typed (or any outline) rewritten as a tidy outline; their words are the source.
  // For a guide with material this is "Regenerate outline": written again from the material, with Undo.
  async function tidyOutline() {
    const before = guide.notes || '';
    setMaking('outline');
    const data = await fetch('/api/guide-notes', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ guide_id: guide.id, force: true }) })
      .then(response => (response.ok ? response.json() : null)).catch(() => null);
    setMaking('');
    if (data?.notes) {
      setGuide(current => ({ ...current, notes: data.notes }));
      setNotesVersion(value => value + 1);
      const verb = hasMaterial ? 'regenerated' : 'written';
      if (before.trim()) offerOutlineUndo(guide.id, guide.title, before, verb);
      else toasts.say(`Outline ${verb}`);
    }
    else if (data?.reason === 'empty') toasts.say('Write a few more notes first');
    else toasts.problem("The outline wasn't written. Try again.");
  }

  async function undoRegenerate(guideId, title, notes) {
    const data = await apiFetch('/guides/' + guideId, { method: 'PATCH', body: JSON.stringify({ title, notes }) });
    if (data?.guide) { setGuide(current => (current && current.id === guideId ? { ...current, notes } : current)); setNotesVersion(value => value + 1); toasts.say('Outline put back'); }
    else toasts.problem(apiErrorMessage(data?.detail, "The old outline wasn't put back."));
  }

  // Flashcards and questions from the notes (lib/autoStudySet.js): on the student's tap for their
  // own notes, on its own for material that came in as notes only (Canvas, Drive, review sets).
  async function makeStudySet({ auto = false } = {}) {
    if (!needsStudySet(guide)) { toasts.say('Write a few more notes first'); return false; }
    setMaking('cards');
    setStudySetError('');
    const made = await makeStudySetFor(guide);
    setMaking('');
    if (made.guide) {
      setGuide(current => (current && current.id === made.guide.id ? { ...current, study_guide: made.guide.study_guide, flashcards: made.guide.flashcards } : current));
      toasts.say(auto ? 'Questions ready' : 'Flashcards and quiz ready');
      return true;
    }
    if (auto) setStudySetError(made.error);
    else toasts.problem(made.error);
    return false;
  }

  // Imported material with notes but no questions: make them now, once per visit.
  useEffect(() => {
    if (!guide?.id || studySetAsked.current === guide.id || !makesStudySetOnOpen(guide)) return;
    studySetAsked.current = guide.id;
    makeStudySet({ auto: true });
  }, [guide?.id, guide?.notes]);

  function onSelection(kind, text) {
    if (kind === 'card') { setCardDraft(text); walkthroughEvent('make-card-open'); }
    // Ask is the one way to the Tutor from a highlight (feedback 16: Explain and Ask both went there).
    // It opens with "Explain …" filled in: Enter explains it, or the student types their own question.
    else { ask(id, `Explain "${text}" `); walkthroughEvent('explain'); }
  }

  if (loadError && !guide) return (
    <div className="c-empty" role="alert">
      <h1 className="c-title">Study guide unavailable</h1>
      <p>{loadError}</p>
      <div className="c-row">
        <button type="button" className="c-btn c-btn--primary" onClick={loadGuide}>Retry</button>
        <button type="button" className="c-btn c-btn--secondary" onClick={() => router.push('/library')}>Library</button>
      </div>
    </div>
  );

  if (!guide || gate === 'waiting' || gate === 'loader') return <LoadingArea phase={gate === 'waiting' ? 'waiting' : 'loader'} label="Loading guide" />;

  const pairs = parseQAPairs(guide.study_guide);
  const notes = guideNotes(guide);
  const got = gotIndexes(gotKeys, pairs);
  const questionProps = { guide, pairs, style: learningStyle?.style, aids: Boolean(learningStyle?.enabled), onGot: markGot, onAsk: pair => ask(id, `Explain this more simply: ${pair.question}`, true) };
  // Notes not yet in outline form are about to be rewritten: show the loader from the first paint,
  // never the old notes first.
  const outlinePending = outlineDue(guide) && notesTriedFor !== guide.id;
  const showSource = sourceOpen && Boolean(guide.has_source);
  const hasTopics = !showSource && !outlinePending && making !== 'outline' && outlineTopics(guide.notes).length > 1;
  const cardCount = guide.flashcards?.length || 0;
  // Printing and refreshing answer choices both work from the guide's questions and answers.
  const hasQuestions = pairs.length >= 2;
  // A guide with no material is the student's own notes until they make cards and a quiz from it.
  const hasMaterial = Boolean(String(guide.study_guide || '').trim());
  const sourceTitle = guide.source_title || (guide.source_url ? 'Source' : '');
  const externalSourceUrl = /^https?:\/\//i.test(guide.source_url || '') ? guide.source_url : '';
  const sourceHref = externalSourceUrl
    || (guide.source_type === 'study_guide' && guide.source_id ? `/guide/${guide.source_id}` : '');
  // Quiz, Timed test and Match live in Learn's "Test yourself". The Quiz tab shows only while a
  // walkthrough step points at it (lib/walkthrough.js), and always in the new shell, where the strip is the
  // guide's only tool list.
  const quizStep = activeStep()?.target === '[data-spot="quiz-pill"]';
  // Imported notes get their questions on their own (above); their study tabs open straight away
  // and wait on that same request.
  const autoSet = makesStudySetOnOpen(guide);
  // A practice set the Tutor made: its Practice board opens straight away; nothing is made on open.
  const practiceOnly = isPracticeSet(guide);
  const tabs = [
    { key: 'outline', label: 'Outline', icon: NotebookText, view: true },
    // A guide that's only notes so far shows these too: opening one makes the cards and quiz first.
    { key: 'learn', label: 'Learn', icon: GraduationCap, href: '/learn/' + id, spot: 'learn-pill', needsCards: true },
    { key: 'flashcards', label: 'Flashcards', icon: Layers, href: '/flashcards/study?guideId=' + id, count: hasMaterial ? cardCount - inAir : undefined, spot: 'cards-pill', event: 'cards-opened', needsCards: true },
    ...(shell || quizStep ? [{ key: 'quiz', label: 'Quiz', icon: Brain, href: '/quiz/' + id, spot: 'quiz-pill', needsCards: true }] : []),
    { key: 'practice', label: 'Practice', icon: PencilRuler, href: '/practice/' + id, needsCards: !practiceOnly },
    ...(nursing ? [{ key: 'nclex', label: 'NCLEX', icon: Stethoscope, href: '/nclex/' + id }] : []),
  ];
  const shownTabs = tabs.filter(tab => !(practiceOnly && !hasMaterial && ['learn', 'flashcards', 'quiz'].includes(tab.key)));
  const makesFirst = tab => tab.needsCards && !hasMaterial && !(autoSet && tab.key !== 'practice');
  async function makeAndOpen(tab) {
    setOpening(tab.key);
    const since = crisisMark();
    const made = await makeStudySet();
    setOpening('');
    if (made && await mayLeave(since)) { // not once a 988 reply showed meanwhile (lib/crisisStay.mjs)
      if (tab.event) walkthroughEvent(tab.event);
      router.push(tab.href);
    }
  }
  const buildTitle = autoSet ? 'Ready once the questions are made' : 'Makes flashcards and a quiz from your notes first';
  // The new shell's strip (the same one the study screens show), in its order and with its icons.
  const stripTabs = shell ? GUIDE_TABS.flatMap(entry => {
    const tab = shownTabs.find(item => item.key === entry.key);
    if (!tab) return [];
    return [{
      ...entry, href: tab.href || '/guide/' + id, count: tab.count, spot: tab.spot,
      onOpen: tab.event ? () => walkthroughEvent(tab.event) : undefined,
      build: makesFirst(tab) ? { busy: opening === tab.key, disabled: Boolean(making), title: buildTitle, run: () => makeAndOpen(tab) } : null,
    }];
  }) : [];

  return (
    <Reveal phase={gate}>
    <article className="c-page guide">
      <Head><title>{pageTitle(guide.title)}</title></Head>
      {shell && <GuideTabs tabs={stripTabs} current="outline" />}
      <header className="guide-head">
        <button type="button" className="c-icon-btn" onClick={() => goBack(router, guide.folder_id ? '/folder/' + guide.folder_id + '?tab=guides' : '/library', previous => isToolOf(previous, id))} aria-label="Back" data-agent-target="guide.back"><ArrowLeft size={20} strokeWidth={1.75} aria-hidden="true" /></button>
        {renaming !== null ? (
          <form className="guide-rename" onSubmit={saveTitle}>
            <input className="c-input guide-title-input" value={renaming} onChange={event => setRenaming(event.target.value)} onBlur={saveTitle} onKeyDown={event => { if (event.key === 'Escape') setRenaming(null); }} aria-label="Guide title" autoFocus />
          </form>
        ) : (
          <h1 className="c-title guide-title">
            <button type="button" ref={titleRef} className="guide-title-btn" onClick={() => setRenaming(guide.title)} data-agent-target="guide.title">{breakAfterUnderscores(guide.title)}</button>
            <span className="guide-rename-slot"><button type="button" className="c-icon-btn guide-rename-btn" onClick={() => setRenaming(guide.title)} aria-label="Rename guide" data-agent-target="guide.rename"><Pencil size={18} strokeWidth={1.75} aria-hidden="true" /></button></span>
          </h1>
        )}
        <button type="button" className={'c-icon-btn c-star' + (guide.is_bookmarked ? ' guide-starred' : '')} onClick={toggleStar} data-agent-target="guide.star" aria-pressed={Boolean(guide.is_bookmarked)} aria-label={guide.is_bookmarked ? 'Unstar' : 'Star'}>
          <LiquidIcon filled={Boolean(guide.is_bookmarked)} />
        </button>
        <Menu
          label="Guide actions"
          target="guide.actions"
          items={[
            { label: 'Edit', icon: SquarePen, onSelect: () => router.push('/create?editGuideId=' + id) },
            ...(CLASSROOMS_ON ? [{ label: 'Add to classroom', icon: Layers, onSelect: () => setSharingToRoom(true) }] : []),
            {
              label: guide.folder_id ? 'Move to class' : 'Add to class',
              icon: FolderInput,
              items: [
                ...classes.map(folder => ({ key: folder.id, label: classLabel(folder.name).title, meta: classLabel(folder.name).code, current: guide.folder_id === folder.id, onSelect: () => moveToClass(folder.id) })),
                ...(guide.folder_id ? [{ label: 'No class', onSelect: () => moveToClass(null) }] : []),
                ...(classes.length ? [] : [{ label: 'Make a class in Library', onSelect: () => router.push('/library') }]),
              ],
            },
            {
              label: 'Export',
              icon: Download,
              items: [
                { label: 'Download (Markdown)', onSelect: () => exportGuide(guide) },
                { label: 'Google Docs', onSelect: () => sendTo('docs') },
                { label: 'Notion', onSelect: () => sendTo('notion') },
                { label: 'Save a copy to Drive', onSelect: saveToDrive },
              ],
            },
            ...(hasQuestions ? [{ label: 'Print quiz', icon: Printer, onSelect: () => setPrinting(true) }, { label: 'Refresh answer choices', icon: RefreshCw, onSelect: refreshChoices }] : []),
            ...(merged.length ? [{
              label: 'Restore merged set',
              icon: ArchiveRestore,
              items: merged.map(backup => ({
                key: backup.id, label: backup.title,
                meta: backup.until ? 'until ' + new Date(backup.until).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : undefined,
                onSelect: () => restoreSet(backup),
              })),
            }] : []),
            { label: 'Delete', icon: Trash2, danger: true, wait: 'wait.delete', onSelect: () => setConfirmDelete(true) },
          ]}
        />
        <Link href={'/session?guideId=' + id} className="c-btn c-btn--primary guide-study-now" data-agent-target="guide.study-now"><Play size={20} strokeWidth={1.75} aria-hidden="true" />Study now</Link>
      </header>
      {printing && <PrintQuizSheet guideId={id} onClose={() => setPrinting(false)} />}
      {guide.origin === 'mcp' && <p className="c-meta guide-origin">Added from {guide.origin_client || 'a connected AI app'}</p>}
      {sharing?.update_available && (
        <button type="button" className="c-chip guide-update" onClick={pullUpdate}><RefreshCw size={16} strokeWidth={1.75} aria-hidden="true" />Update available</button>
      )}
      {!sharing?.linked && <ClassChip guideId={id} title={guide.title} onFiled={() => loadSharing()} />}
      {dupOther && (
        <p className="guide-dup">
          <Copy size={16} strokeWidth={1.75} aria-hidden="true" />
          <span>Looks like the same material as <strong>{dupOther.title}</strong>.</span>
          <button type="button" className="guide-dup-review" onClick={() => setMerging(dupPair)}>Review</button>
        </p>
      )}
      {merging && <MergeSheet pair={merging} onClose={() => setMerging(null)} />}
      <div className="guide-meta">
        {sourceTitle && (sourceHref || sourceTitle.trim().toLowerCase() !== (guide.title || '').trim().toLowerCase()) && (
          <span className="guide-src">
            {sourceHref
              ? <a href={sourceHref} target={externalSourceUrl ? '_blank' : undefined} rel={externalSourceUrl ? 'noopener noreferrer' : undefined}><ExternalLink size={16} strokeWidth={1.75} aria-hidden="true" />{sourceTitle}</a>
              : sourceTitle}
          </span>
        )}
        <VisibilityChip
          guide={guide}
          course={sharing?.class || null}
          copy={Boolean(sharing?.linked || guide.linked_set_id || guide.forked_from_guide_id)}
          onChange={onVisibility}
          onToast={toasts.say}
        />
      </div>

      {nclexNew && (
        <div className="guide-nclex" role="status">
          <Stethoscope size={20} strokeWidth={1.75} aria-hidden="true" />
          <span>Nursing material detected: NCLEX practice added.</span>
          <span className="c-spacer" />
          <Link href={'/nclex/' + id} className="c-btn c-btn--quiet">Try it</Link>
          <button type="button" className="c-icon-btn" onClick={() => setNclexNew(false)} aria-label="Dismiss"><X size={18} strokeWidth={1.75} aria-hidden="true" /></button>
        </div>
      )}

      {!shell && <div className="guide-tabs-row">
        <nav className="c-pills" aria-label="Study this guide">
          {shownTabs.map(tab => {
            const content = <><tab.icon size={20} strokeWidth={1.75} aria-hidden="true" />{tab.label}{tab.count !== undefined && <span className="c-meta">{tab.count}</span>}</>;
            if (tab.view) return <span key={tab.key} className="c-pill" aria-current="page">{content}</span>;
            if (makesFirst(tab)) {
              const busy = opening === tab.key;
              return (
                <button key={tab.key} type="button" className={'c-pill' + (busy ? ' is-making' : '')} data-spot={tab.spot} data-agent-target={'guide.tab.' + tab.key} data-agent-builds="" disabled={Boolean(making)} aria-busy={busy} title={buildTitle}
                  onClick={() => makeAndOpen(tab)}>
                  {busy ? <><CordiaLoader size={20} label="" />Making cards…</> : content}
                </button>
              );
            }
            return <Link key={tab.key} className="c-pill" href={tab.href} data-spot={tab.spot} data-agent-target={'guide.tab.' + tab.key} onClick={tab.event ? () => walkthroughEvent(tab.event) : undefined}>{content}</Link>;
          })}
        </nav>
      </div>}
      {practiceOnly && !hasMaterial && (
        <p className="c-meta guide-practice-only">
          Practice problems the Tutor made{guide.source_title ? ` from ${guide.source_title}` : ''}.
          <Link className="c-btn c-btn--secondary c-btn--sm" href={'/practice/' + id}>Open Practice</Link>
        </p>
      )}
      {making === 'cards' && (autoSet
        ? <p className="guide-making guide-auto-set" role="status"><CordiaLoader size={20} label="" />Making questions from your notes… Learn and Flashcards are ready to open; they start when this finishes.</p>
        : <p className="c-meta guide-making" role="status">Making flashcards and a quiz from your notes. This takes about a minute; it opens when it's ready.</p>)}
      {studySetError && autoSet && making !== 'cards' && (
        <p className="guide-making guide-auto-set is-error" role="alert">
          {studySetError}
          <button type="button" className="c-btn c-btn--secondary c-btn--sm" onClick={() => makeStudySet({ auto: true })}>Try again</button>
        </p>
      )}

      {asked && hasMaterial && (
        <HighlightArea key={asked.index} onSelection={onSelection}>
          <GuideQuestion {...questionProps} index={asked.index} got={got.has(asked.index)} explaining={asked.explain} onClose={() => setAsked(null)}
            onShow={!outlinePending && making !== 'outline' && pairs[asked.index] && lineForQuestion(String(guide.notes || '').split('\n'), pairs[asked.index]) >= 0 ? () => setAsked(current => ({ ...current, show: (current.show || 0) + 1 })) : undefined} />
        </HighlightArea>
      )}
      <div className={'guide-outline' + (hasTopics ? ' has-topics' : '') + (showSource ? ' has-source' : '')}>
        {hasTopics && <OutlineTopics key={guide.id} notes={guide.notes} after={pairs.length > 0 && { label: 'Questions', target: 'guide-questions' }} />}
        <div className="guide-main">
        <section className="c-card guide-notes" aria-label="Outline" aria-busy={outlinePending}>
          {outlinePending || making === 'outline'
            ? <SectionLoader height={160} label="Writing the outline" />
            : <OutlineEditor guide={guide} version={notesVersion} find={asked?.show && { ...pairs[asked.index], at: asked.show }}
                tools={(hasMaterial || isStudyGuideNotes(guide.notes)) && (
                  <button type="button" className="c-btn c-btn--quiet c-btn--sm" onMouseDown={event => event.preventDefault()} disabled={Boolean(making)} onClick={tidyOutline}>
                    <RefreshCw size={16} strokeWidth={1.75} aria-hidden="true" />Regenerate outline
                  </button>
                )} onSaved={saved => setGuide(current => ({ ...current, notes: saved }))} onAction={onSelection} narrow={showSource}
                readTools={guide.has_source && (
                  <button ref={sourceButton} type="button" className="c-btn c-btn--secondary c-btn--sm guide-source-btn" aria-expanded={showSource} data-agent-target="guide.source" onClick={() => setSourceOpen(value => !value)}>
                    <FileText size={16} strokeWidth={1.75} aria-hidden="true" />Source
                  </button>
                )}
                placeholder={hasMaterial ? 'Add your own notes anywhere…' : 'Type your notes. Use Heading for a new topic and Bullet for points.'} />}
        </section>
        {pairs.length > 0 && <HighlightArea onSelection={onSelection}><GuideQuestions key={guide.id} {...questionProps} got={got} progress={guide.read_progress || 0} /></HighlightArea>}
        {hasMaterial && !pairs.length && (
          <HighlightArea onSelection={onSelection}>
            <section className="c-card guide-text" aria-label="Study guide"><h2 className="c-section-title">Study guide</h2><p className="c-study">{guide.study_guide}</p></section>
          </HighlightArea>
        )}
        </div>
        {showSource && <SourcePane guideId={guide.id} onSelection={onSelection} onClose={() => { setSourceOpen(false); requestAnimationFrame(() => sourceButton.current?.focus()); }} />}
      </div>

      {cardDraft !== null && <MakeCard front={cardDraft} onSave={saveCard} onClose={() => setCardDraft(null)} />}
      {sharingToRoom && (
        <AddToClassroom item={{ type: 'guide', id, title: guide.title, mine: true, private: (guide.visibility || 'private') === 'private' }}
          onClose={() => setSharingToRoom(false)}
          onAdded={room => { setSharingToRoom(false); setGuide(current => ({ ...current, visibility: current.visibility === 'private' || !current.visibility ? 'classroom' : current.visibility })); toasts.say(`Added to ${room?.name || 'the classroom'}`); }} />
      )}
      {confirmDelete && <ConfirmDialog title={`Delete ${guide.title}?`} onConfirm={deleteGuide} onCancel={() => setConfirmDelete(false)} />}

      <style jsx>{`
        .guide { gap: 16px; }
        .guide-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .guide-origin { margin: -4px 0 0 48px; font-size: 0.8125rem; }
        .guide-dup { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 0; padding: 10px 14px; border-radius: var(--r-input); background: var(--olive-tint); color: var(--ink); font: 500 0.9375rem/1.4 var(--font-sans); }
        .guide-dup :global(svg) { color: var(--olive-ink); flex: none; }
        .guide-dup span { min-width: 0; overflow-wrap: anywhere; }
        .guide-dup-review { min-height: 32px; padding: 0 4px; border: 0; background: none; color: var(--olive-ink); font: 600 0.9375rem/1 var(--font-sans); cursor: pointer; }
        .guide-dup-review:hover { color: var(--ink); }
        /* The pencil sits one gap after the end of the title's first line and is centred on it, however many
           lines the title wraps to: the title button is narrowed to its widest line (useShrinkWrap, with
           balanced lines so the first is about as wide), the pencil slides back by whatever a shorter first line leaves, and its slot is exactly one title line tall. */
        .guide-title { --guide-title-size: var(--fs-40); flex: 1 1 0; min-width: 0; display: flex; align-items: flex-start; gap: var(--space-3); overflow-wrap: anywhere; }
        .guide-rename-slot { --guide-title-line: calc(var(--guide-title-size) * var(--lh-title)); flex: 0 0 auto; display: flex; align-items: flex-start; height: var(--guide-title-line); transform: translateX(calc(var(--first-line-slack, 0px) * -1)); /* back to one gap after a first line shorter than the widest */ }
        .guide-title :global(.guide-rename-btn) { position: relative; width: var(--icon-btn-s); height: var(--icon-btn-s); margin-block: calc((var(--guide-title-line) - var(--icon-btn-s)) / 2); color: var(--muted); }
        /* A finger needs 44px: the same quiet circle with a larger target around it, measured from the padding box so its border doesn't shorten it. */
        @media (pointer: coarse) { .guide-title :global(.guide-rename-btn)::after { content: ''; position: absolute; inset: calc((var(--hit) - 100%) / -2); } }
        .guide-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; margin: -8px 0 0 48px; }
        .guide-nclex { display: flex; align-items: center; gap: 10px; padding: 8px 8px 8px 16px; border-radius: var(--r-row); background: var(--olive-tint); font: 600 0.9375rem/1.4 var(--font-sans); }
        .guide-nclex :global(.lucide) { color: var(--olive-ink); flex: 0 0 auto; }
        .guide-making { margin: -4px 0 0; }
        .guide-practice-only { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); margin: -4px 0 0; }
        .guide-auto-set { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; font: 600 0.9375rem/1.4 var(--font-sans); color: var(--ink); }
        .guide-auto-set.is-error { color: var(--error); }
        .guide-tabs-row :global(.c-pill.is-making) { opacity: 1; color: var(--ink); }
        .guide-tabs-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
        /* Scrolling (phones) or wrapping (mouse and room) comes from .c-pills in system.css. */
        .guide-tabs-row .c-pills { flex: 1 1 auto; min-width: 0; max-width: 100%; }
        .guide-tabs-row .c-pills :global(.c-pill) { flex: 0 0 auto; }
        .guide-tabs-row, .guide-head { min-width: 0; max-width: 100%; }
        /* The topic list beside the outline from 1200px; without one (fewer than two topics) the outline has the row. */
        .guide-outline { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; align-items: start; }
        .guide-main { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; min-width: 0; }
        .guide-source-btn[aria-expanded='true'] { color: var(--olive-ink); }
        @media (min-width: 1200px) {
          .guide-outline.has-topics { grid-template-columns: 232px minmax(0, 1fr); }
          .guide-outline.has-source { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .has-source .guide-notes { padding: 24px; }
        }
        /* No room for both: the source takes the outline's place until it is closed. */
        @media (max-width: 1199px) { .has-source .guide-main { display: none; } }
        /* min-width 0 and overflow-wrap anywhere: a title with no break points (a URL) breaks
           inside the row instead of pushing the pencil off a phone screen; normal titles still wrap at spaces, and hyphens: auto hyphenates a word that has to break. */
        .guide-title-btn { min-width: 0; overflow-wrap: anywhere; hyphens: auto; max-width: 100%; padding: 0; border: 0; background: none; color: inherit; font: inherit; letter-spacing:-0.015em; text-align: left; cursor: text; border-radius:var(--r-input); width: fit-content; text-wrap: balance; }
        .guide-title-btn:hover { color: var(--olive-ink); }
        .guide-rename { flex: 1 1 auto; min-width: 0; }
        .guide-title-input { font:600 1.75rem/1.15 var(--font-display); height: 52px; }
        .guide-src { font:600 0.8125rem/1.5 var(--font-sans); }
        .guide-src a { display: inline-flex; align-items: center; gap: 6px; }
        .guide-notes { display: grid; gap: 16px; padding: 32px 40px; }
        .guide-notes :global(.c-section-title) { margin: 0; }
        .guide-notes { gap: 32px; }
        .guide-text { display: grid; gap: 12px; padding: 24px 40px; }
        .guide-text > * { margin: 0; }
        .guide-text p { max-width: 68ch; white-space: pre-wrap; overflow-wrap: anywhere; }
        .guide-outline-section { display: grid; gap: 16px; }
        .guide-outline-body { display: grid; gap: 16px; min-width: 0; }
        .guide-outline-section.has-visual { grid-template-columns: minmax(0, 1fr) minmax(320px, 48%); gap: 28px; align-items: start; }
        @media (max-width: 1099px) { .guide-outline-section.has-visual { grid-template-columns: minmax(0, 1fr); } }
        .guide-notes ul { margin: 0; padding-left: 20px; display: grid; gap: 8px; }
        .guide-notes .guide-sub { margin-top: 6px; gap: 4px; list-style: circle; color: var(--muted-ink); }
        .guide-notes :global(strong) { font-weight: 600; color: var(--ink); }
        .guide-overview { margin: 0; padding-bottom: 24px; border-bottom: 1px solid var(--line); font: 400 var(--fs-20)/1.5 var(--font-sans); color: var(--ink); }
        .guide-outline-num { display: inline-grid; place-items: center; width: 28px; height: 28px; margin-right: 10px; border-radius: 50%; background: var(--olive-tint); color: var(--olive-ink); font: 600 var(--fs-13)/1 var(--font-sans); vertical-align: 3px; }
        .guide-key { display: grid; gap: 16px; padding: 24px 28px; border-radius: var(--r-row); background: var(--olive-tint); }
        @media (max-width: 767px) {
          .guide-meta { margin-left: 0; }
          .guide-notes { padding: 24px 18px; }
          .guide-text { padding: 18px; }
          .guide-head :global(.guide-study-now) { order: 5; width: 100%; justify-content: center; }
          /* Phones: back and the actions share the top row; the title gets its own full-width row below. */
          .guide-head > :first-child { margin-right: auto; }
          .guide-title, .guide-rename { order: 4; flex: 1 1 100%; }
          .guide-title { --guide-title-size: var(--fs-28); }
          .guide-head :global(:is(.guide-title, .guide-title-btn, .guide-title-input)) { font-size: var(--fs-28) !important; overflow-wrap: break-word; hyphens: auto; }
        }
      `}</style>
    </article>
    </Reveal>
  );
}

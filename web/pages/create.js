import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { ArrowLeft, Download, Plus, Upload, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { loadFolders } from '../lib/folders';
import { useRequireAuth } from '../lib/auth';
import { pairsToCards, pairsToGuide } from '../lib/guideCreate';
import { openNewSheet } from '../lib/newSheet';
import QuizletImport from '../components/QuizletImport';
import CardPhoto from '../components/CardPhoto';
import CardVisualsBulk from '../components/CardVisualsBulk';
import { studentSet } from '../lib/browserStore.mjs';
import { crisisMark, mayLeave } from '../lib/crisisStay.mjs';
import { sayKept } from '../lib/toasts';
import { classNameDisplay } from '../lib/classLabel';

// Write cards by hand, edit a guide's cards, or import a Quizlet set. Guides from files, pasted
// text and links are made in the New sheet.
const MANUAL_DRAFT_KEY = 'autostudy_manual_draft';
// Pasted text from before uploads moved to the New sheet: handed to it once, then cleared.
const SOURCE_DRAFT_KEY = 'autostudy_text_draft';
const EMPTY_PAIRS = () => [{ term: '', definition: '' }, { term: '', definition: '' }];

export default function CreateGuidePage() {
  const router = useRouter();
  const { ready } = useRequireAuth();
  const isEdit = Boolean(router.query.editGuideId);
  const [title, setTitle] = useState('');
  const [quizletOpen, setQuizletOpen] = useState(false);
  const [manualPairs, setManualPairs] = useState(EMPTY_PAIRS);
  const [cardCount, setCardCount] = useState('');
  const [folders, setFolders] = useState([]);
  const [selectedFolder, setSelectedFolder] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const termInputs = useRef([]);
  const answerInputs = useRef([]);
  const [focusTerm, setFocusTerm] = useState(null);

  useEffect(() => {
    if (router.query.editGuideId) return;
    try {
      const manualDraft = JSON.parse(localStorage.getItem(MANUAL_DRAFT_KEY) || 'null');
      if (manualDraft?.pairs?.length) {
        setManualPairs(manualDraft.pairs);
        if (manualDraft.title) setTitle(manualDraft.title);
      }
    } catch { /* no readable draft: start empty */ }
  }, []);

  useEffect(() => {
    if (!ready || isEdit) return;
    try {
      const sourceDraft = JSON.parse(localStorage.getItem(SOURCE_DRAFT_KEY) || 'null');
      localStorage.removeItem(SOURCE_DRAFT_KEY);
      if (sourceDraft?.content?.trim()) openNewSheet('paste', { text: sourceDraft.content, title: sourceDraft.title });
    } catch { /* no readable draft */ }
  }, [ready, isEdit]);

  useEffect(() => {
    if (isEdit) return;
    try {
      if (manualPairs.some(pair => pair.term.trim() || pair.definition.trim())) {
        studentSet('local', MANUAL_DRAFT_KEY, JSON.stringify({ title, pairs: manualPairs }));
      } else {
        localStorage.removeItem(MANUAL_DRAFT_KEY);
      }
    } catch { /* storage blocked: drafts are a convenience */ }
  }, [isEdit, manualPairs, title]);

  useEffect(() => {
    const editId = router.query.editGuideId;
    if (!ready || !editId) return;
    apiFetch('/guides/' + editId).then(data => {
      if (!data?.guide) return;
      setTitle(data.guide.title || '');
      const pairs = [];
      let question = '';
      for (const line of (data.guide.study_guide || '').split('\n')) {
        const questionMatch = line.match(/^Q\d+:\s*(.+)/);
        const answerMatch = line.match(/^A\d+:\s*(.+)/);
        if (questionMatch) question = questionMatch[1].trim();
        if (answerMatch && question) {
          pairs.push({ term: question, definition: answerMatch[1].trim() });
          question = '';
        }
      }
      // Photos live on the saved cards, not in the Q/A text.
      const cards = Array.isArray(data.guide.flashcards) ? data.guide.flashcards : [];
      pairs.forEach((pair, index) => {
        const card = cards.find(item => item?.front?.trim() === pair.term) || cards[index];
        if (card?.front_image) pair.frontImage = card.front_image;
        if (card?.front_image_dark) pair.frontImageDark = card.front_image_dark;
        if (card?.image) pair.image = card.image;
        if (card?.image_dark) pair.imageDark = card.image_dark;
      });
      if (pairs.length) setManualPairs(pairs);
    });
  }, [ready, router.query.editGuideId]);

  useEffect(() => {
    if (router.query.import === 'quizlet' && !router.query.editGuideId) setQuizletOpen(true);
  }, [router.query.import, router.query.editGuideId]);

  // Imported cards replace an empty editor, or follow the cards already written.
  function importQuizlet({ title: setTitleText, cards }) {
    setQuizletOpen(false);
    setError('');
    setManualPairs(current => {
      const kept = current.filter(pair => pair.term.trim() || pair.definition.trim());
      return [...kept, ...cards.map(card => ({ term: card.term, definition: card.definition }))];
    });
    if (setTitleText && !title.trim()) setTitle(setTitleText.slice(0, 120));
  }

  useEffect(() => {
    if (!ready) return;
    loadFolders().then(data => {
      const nextFolders = data?.folders || [];
      setFolders(nextFolders);
      const folderId = router.query.folder;
      if (folderId && nextFolders.some(folder => folder.id === folderId)) setSelectedFolder(folderId);
    });
  }, [ready, router.query.folder]);

  const completePairs = manualPairs.filter(pair => pair.term.trim() && pair.definition.trim());

  const applyCardCount = useCallback(count => {
    const size = Math.min(parseInt(count, 10) || 0, 100);
    if (size < 1) return;
    setManualPairs(previous => previous.length < size
      ? [...previous, ...Array.from({ length: size - previous.length }, () => ({ term: '', definition: '' }))]
      : previous.slice(0, size));
  }, []);

  useEffect(() => {
    if (focusTerm === null) return;
    termInputs.current[focusTerm]?.focus();
    setFocusTerm(null);
  }, [focusTerm, manualPairs.length]);

  // Enter in a question moves to its answer; Enter in an answer starts the next card.
  function handleCardKey(event, index, field) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (field === 'term') {
      answerInputs.current[index]?.focus();
      return;
    }
    const next = manualPairs[index + 1];
    if (!next || next.term.trim()) {
      setManualPairs(pairs => [...pairs.slice(0, index + 1), { term: '', definition: '' }, ...pairs.slice(index + 1)]);
    }
    setFocusTerm(index + 1);
  }

  function updatePair(index, field, value) {
    setManualPairs(previous => previous.map((pair, pairIndex) => pairIndex === index ? { ...pair, [field]: value } : pair));
  }

  // A side's picture and, for a visual Cordia drew, its dark-mode drawing ('' clears both).
  function updatePicture(index, field, url, dark = '') {
    setManualPairs(previous => previous.map((pair, pairIndex) => pairIndex === index ? { ...pair, [field]: url, [`${field}Dark`]: url ? dark : '' } : pair));
  }

  // A drawing from Make visuals: on the card it was made for, found again by its term if rows moved meanwhile, and
  // never over a picture the student added while it drew.
  function placeVisual({ index, term }, url, dark) {
    setManualPairs(previous => {
      const at = previous[index]?.term.trim() === term ? index : previous.findIndex(pair => pair.term.trim() === term && !pair.frontImage);
      if (at < 0 || previous[at].frontImage) return previous;
      return previous.map((pair, pairIndex) => pairIndex === at ? { ...pair, frontImage: url, frontImageDark: dark } : pair);
    });
  }

  async function saveManualGuide() {
    setError('');
    if (!completePairs.length) {
      setError('Add one full card.');
      return;
    }
    setStatus('saving');
    const since = crisisMark();
    try {
      const editId = router.query.editGuideId;
      const saved = await apiFetch(editId ? '/guides/' + editId : '/guides', {
        method: editId ? 'PATCH' : 'POST',
        body: JSON.stringify({
          title: title.trim() || 'Custom Study Guide',
          keep_title: Boolean(title.trim()),
          study_guide: pairsToGuide(completePairs),
          flashcards: pairsToCards(completePairs),
          ...(selectedFolder ? { folder_id: selectedFolder } : {}),
        }),
      });
      if (!saved?.guide) throw new Error('Failed to save guide.');
      localStorage.removeItem(MANUAL_DRAFT_KEY);
      if (await mayLeave(since)) { router.push('/guide/' + saved.guide.id); return; }
      // A 988 reply showed while it saved: the student stays here (lib/crisisStay.mjs), with a fresh sheet so nothing saves twice.
      if (!editId) { setTitle(''); setManualPairs(EMPTY_PAIRS); }
      setStatus('');
      sayKept('Saved to your Library');
    } catch (caught) {
      setError(caught.message || 'Failed to save guide.');
      setStatus('');
    }
  }

  if (!ready) return null;

  const busy = status === 'saving';
  const createLabel = busy ? 'Saving…' : isEdit ? 'Update' : 'Make guide';

  return (
    <div className="fade-in create-split-page">
      <header className="c-page-head create-head">
        <div className="c-row">
          <button type="button" className="c-icon-btn" onClick={() => router.push(isEdit ? '/guide/' + router.query.editGuideId : '/library')} aria-label="Back" data-agent-target="create.back"><ArrowLeft size={20} strokeWidth={1.75} aria-hidden="true" /></button>
          <h1 className="c-title">{isEdit ? 'Edit guide' : 'Write cards'}</h1>
        </div>
        <button type="button" className="c-btn c-btn--primary create-split-submit" data-agent-target="create.save" onClick={saveManualGuide} disabled={busy}>{createLabel}</button>
      </header>

      {error && <div className="create-banner create-banner-error" role="alert">
        <span>{error}</span>
      </div>}

      <div className="create-split-grid is-single">
        <section className="create-window">
          <div className="create-window-head">
            <h2 className="c-section-title create-window-title">Cards</h2>
            <div className="c-row c-row--wrap">
              {!isEdit && (
                <>
                  <button type="button" className="c-btn c-btn--quiet create-import" data-agent-target="create.import" onClick={() => setQuizletOpen(true)}><Download size={18} strokeWidth={1.75} aria-hidden="true" />Import from Quizlet</button>
                  <button type="button" className="c-btn c-btn--quiet" onClick={() => openNewSheet('upload')} data-agent-target="create.from-file"><Upload size={18} strokeWidth={1.75} aria-hidden="true" />Make from a file</button>
                </>
              )}
              <CardVisualsBulk pairs={manualPairs} onPicture={placeVisual} saveLabel={isEdit ? 'Update' : 'Make guide'} />
            </div>
          </div>
          <div className="create-manual-header"><span className="c-meta">{completePairs.length} cards</span><label>Card slots <input className="c-input" type="number" inputMode="numeric" min="1" max="100" data-agent-target="create.slots" placeholder={String(manualPairs.length)} value={cardCount} onChange={event => setCardCount(event.target.value)} onBlur={() => applyCardCount(cardCount)} /></label></div>
          <div className="create-cards-list">
            {manualPairs.map((pair, index) => (
              <div className="create-card" key={index}>
                <div className="create-card-num">{index + 1}</div>
                <div className="create-card-body">
                  <div className="create-card-side">
                    <input ref={element => { termInputs.current[index] = element; }} onKeyDown={event => handleCardKey(event, index, 'term')} className="create-card-input create-card-term" value={pair.term} onChange={event => updatePair(index, 'term', event.target.value)} placeholder="Term" aria-label={`Term ${index + 1}`} data-agent-target={`create.term:${index}`} />
                    <CardPhoto value={pair.frontImage} dark={pair.frontImageDark} onChange={(url, dark) => updatePicture(index, 'frontImage', url, dark)} onError={setError} label={`Add photo to term ${index + 1}`} side={pair.term} other={pair.definition} target={`create.term-photo:${index}`} removeTarget={`create.term-photo.clear:${index}`} visualTarget={`create.term-visual:${index}`} />
                  </div>
                  <div className="create-card-divider" />
                  <div className="create-card-side">
                    <input ref={element => { answerInputs.current[index] = element; }} onKeyDown={event => handleCardKey(event, index, 'definition')} className="create-card-input create-card-def" value={pair.definition} onChange={event => updatePair(index, 'definition', event.target.value)} placeholder="Definition" aria-label={`Definition ${index + 1}`} data-agent-target={`create.definition:${index}`} />
                    <CardPhoto value={pair.image} dark={pair.imageDark} onChange={(url, dark) => updatePicture(index, 'image', url, dark)} onError={setError} label={`Add photo to definition ${index + 1}`} side={pair.definition} other={pair.term} target={`create.definition-photo:${index}`} removeTarget={`create.definition-photo.clear:${index}`} visualTarget={`create.definition-visual:${index}`} />
                  </div>
                </div>
                {manualPairs.length > 1 && <button type="button" className="create-card-remove" onClick={() => setManualPairs(pairs => pairs.filter((_, pairIndex) => pairIndex !== index))} aria-label={`Remove card ${index + 1}`} data-agent-wait={`wait.delete.card:${index}`}><X size={18} strokeWidth={1.75} aria-hidden="true" /></button>}
              </div>
            ))}
          </div>
          <button type="button" className="c-btn c-btn--quiet create-add-card" data-agent-target="create.add-card" onClick={() => setManualPairs(pairs => [...pairs, { term: '', definition: '' }])}><Plus size={20} strokeWidth={1.75} aria-hidden="true" />Add card</button>
        </section>
      </div>

      <section className="create-split-settings">
        <label><span>Title</span><input className="c-input create-input" data-agent-target="create.title" value={title} onChange={event => setTitle(event.target.value)} placeholder="Auto" disabled={busy} /></label>
        <label><span>Class</span><select className="c-select create-select" data-agent-target="create.class" value={selectedFolder} onChange={event => setSelectedFolder(event.target.value)} disabled={busy}><option value="">No class</option>{folders.map(folder => <option key={folder.id} value={folder.id}>{classNameDisplay(folder.name)}</option>)}</select></label>
      </section>

      {quizletOpen && <QuizletImport initialUrl={typeof router.query.url === 'string' ? router.query.url : ''} onImport={importQuizlet} onCancel={() => setQuizletOpen(false)} />}
    </div>
  );
}

// What search_my_materials (the same search connected apps use) found, as rows for the list.
const HREF = {
  study_guide: hit => '/guide/' + hit.id,
  flashcard: hit => `/flashcards/study?guideId=${hit.id}`,
  note: hit => '/smartnotes?id=' + hit.id,
  lecture: hit => '/lecture/' + hit.id,
};
const KIND = { study_guide: 'guide', flashcard: 'card', note: 'note', lecture: 'lecture' };
export function searchRows(hits) {
  const rows = (Array.isArray(hits) ? hits : []).filter(hit => HREF[hit.kind]).map(hit => {
    const kind = KIND[hit.kind];
    const title = kind === 'card' ? String(hit.snippet || '').split(' — ')[0] : (hit.title || 'Untitled');
    return { key: `${kind}${hit.id}:${hit.card_index ?? ''}`, kind, id: hit.id, title, meta: kind === 'card' ? hit.title : '', href: HREF[hit.kind](hit) };
  });
  const order = ['guide', 'card', 'note', 'lecture'];
  return uniqueRows(order.flatMap(kind => rows.filter(row => row.kind === kind).slice(0, 6)));
}

// The guide ids that never show again under Public sets (Discover lists public sets from everyone, the
// student included): every guide in their library, whether or not the search listed it, every guide or card
// row the search found, and the set each library guide was copied from (forked_from_guide_id: a saved class
// set or a copied public set) once that copy is on the list.
// Ids only, never titles: two different sets can share a name.
export function ownedGuideIds(guides, rows) {
  const listed = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    if ((row?.kind === 'guide' || row?.kind === 'card') && row.id) listed.add(String(row.id));
  }
  const ids = new Set(listed);
  for (const guide of Array.isArray(guides) ? guides : []) {
    if (!guide?.id) continue;
    ids.add(String(guide.id));
    if (guide.forked_from_guide_id && listed.has(String(guide.id))) ids.add(String(guide.forked_from_guide_id));
  }
  return ids;
}

// THE RULE for what the palette lists and what Enter opens: only rows that belong to the CURRENT query (or to
// Recent while the field is empty). One function decides it, and the component acts on nothing else.
//  - empty field: the recent rows, which belong;
//  - this query failed: only its own public sets (`publicOnly`), which belong, and the status line;
//  - this query was answered: the answered rows, which belong;
//  - still out: the last list that belonged to anything stays on screen so nothing collapses, but it is only
//    a picture (`belongs` false): no row of it is active, clickable or opened by Enter.
// `answerQ` / `failedQ` are the queries the last answer / failure were for; a result for any other query
// is the same as no result.
export function screenList({ q, answerQ = '', failedQ = '', recent = [], answered = [], publicOnly = [], held = { owner: '', rows: [] } }) {
  if (!q) return { state: 'recent', owner: '', rows: recent, belongs: true };
  if (failedQ === q) return { state: 'unreachable', owner: q, rows: publicOnly, belongs: true };
  if (answerQ === q) return { state: 'answered', owner: q, rows: answered, belongs: true };
  return { state: 'searching', owner: held.owner, rows: held.rows, belongs: false };
}

// The row Enter (or a click) may open at `index`: none unless the list belongs to the current query.
export function actionableRow(list, index) {
  return list?.belongs ? list.rows[index] || null : null;
}

// Each row once, by its stable key (kind and id, and the card's place for a card), in order.
export function uniqueRows(rows) {
  const seen = new Set();
  return (Array.isArray(rows) ? rows : []).filter(row => {
    if (!row?.key || seen.has(row.key)) return false;
    seen.add(row.key);
    return true;
  });
}

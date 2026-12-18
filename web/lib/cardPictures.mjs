// Which picture goes with a question in Learn, Quiz and the printed quiz: the one on the front of the flashcard for
// the same idea. A card and a quiz question share an idea_id (backend/services/ideas.py); without one, the same
// question (lower-case, punctuation and extra spaces gone, like ideas.normalize). Only the front's picture: the
// back's would show the answer. Pure, for the pages and tests.
export const questionKey = text => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// cards -> { byIdea: Map, byQuestion: Map } of { src, dark }.
export function frontPictures(cards, isPicture) {
  const byIdea = new Map();
  const byQuestion = new Map();
  for (const card of Array.isArray(cards) ? cards : []) {
    if (!card || !isPicture(card.front_image)) continue;
    const picture = { src: card.front_image, dark: isPicture(card.front_image_dark) ? card.front_image_dark : '' };
    if (card.idea_id && !byIdea.has(card.idea_id)) byIdea.set(card.idea_id, picture);
    const key = questionKey(card.front);
    if (key && !byQuestion.has(key)) byQuestion.set(key, picture);
  }
  return { byIdea, byQuestion };
}

export function pictureFor(pictures, item) {
  if (!pictures || !item) return null;
  return (item.idea_id && pictures.byIdea.get(item.idea_id)) || pictures.byQuestion.get(questionKey(item.question)) || null;
}

// The same questions, each with `picture` when its card has one (the list itself is never changed).
export function withPictures(questions, cards, isPicture) {
  if (!Array.isArray(questions)) return questions;
  const pictures = frontPictures(cards, isPicture);
  if (!pictures.byIdea.size && !pictures.byQuestion.size) return questions;
  return questions.map(question => {
    const picture = pictureFor(pictures, question);
    return picture ? { ...question, picture } : question;
  });
}

// What the engine is asked to draw: the side's own words, with the other side as context. When the student typed
// what to draw, that is the drawing's subject and the card is its context.
// (Make a visual, lib/cardVisual.js.)
export function cardVisualAsk({ side = '', other = '', prompt = '' }) {
  const own = String(side).trim();
  const typed = String(prompt).trim();
  const context = String(other).trim();
  if (typed) return { text: typed, context: [own, context].filter(Boolean).join('\n'), request: typed };
  return { text: own, context, request: '' };
}

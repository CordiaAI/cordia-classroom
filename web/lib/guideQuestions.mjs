// The guide's questions beside its outline: which topic each belongs to, and which ones the student marked Got it.
// Pure, so web/tests/guide-questions.test.mjs can run it.
import { bestLine, words } from './outlineTopics.mjs';

// [{ topic, indexes }] in outline order; every question is in exactly one group. One that no outline line covers goes
// in a last group with topic '' (as do all of them when the outline has no headings).
export function questionTopics(notes, pairs) {
  const topics = [];
  const lines = [];
  for (const raw of String(notes || '').split('\n')) {
    const line = raw.trim().replace(/\*\*/g, '');
    if (line.startsWith('## ') && line.slice(3).trim()) topics.push({ topic: line.slice(3).trim(), indexes: [] });
    if (topics.length && line) lines.push({ words: [...words(line)], topic: topics.length - 1 });
  }
  const rest = { topic: '', indexes: [] };
  const lineWords = lines.map(line => line.words);
  pairs.forEach((pair, index) => {
    const at = bestLine(lineWords, pair);
    (at < 0 ? rest : topics[lines[at].topic]).indexes.push(index);
  });
  return [...topics, rest].filter(group => group.indexes.length);
}

// Got it marks are kept per question text, so they survive questions being added, removed or reordered.
export function questionKey(question) {
  let hash = 5381;
  for (const char of String(question || '').trim().toLowerCase()) hash = ((hash * 33) ^ char.codePointAt(0)) >>> 0;
  return hash.toString(36);
}

export const gotIndexes = (keys, pairs) => new Set(pairs.flatMap((pair, index) => (keys.includes(questionKey(pair.question)) ? [index] : [])));

// How many questions count as got: the marks on this device, or the guide's saved progress when that is further along
// (marked on another device, or before marks were kept).
export const gotCount = (marked, progress, total) => Math.min(total, Math.max(marked, Math.round((Number(progress) || 0) * total)));

// The guide's progress (0-1) after a mark: the share got, never below what is already saved.
export const progressAfter = (marked, progress, total) => Math.max(Number(progress) || 0, total ? marked / total : 0);

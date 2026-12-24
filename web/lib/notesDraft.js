import { studentSet } from './browserStore.mjs';

// Notes typed while recording stay on this device until the lecture is saved (a reload keeps them).
const DRAFT_KEY = 'cordiaLectureNotesDraft';
export function readDraft() { try { return localStorage.getItem(DRAFT_KEY) || ''; } catch { return ''; } }
export function writeDraft(text) { try { if (text) studentSet('local', DRAFT_KEY, text); else localStorage.removeItem(DRAFT_KEY); } catch { /* storage blocked */ } }
// These notes went with their own recording: they are not the start of the next one's.
export function dropDraft(notes) { if (notes && readDraft() === notes) writeDraft(''); }

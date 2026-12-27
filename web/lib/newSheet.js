import { defaultSheetClass, getSheetScopeClass } from './sheetClass.mjs';

export const NEW_SHEET_EVENT = 'cordia:new';

// Opens the "New guide" sheet from anywhere. mode: upload | paste | link | record.
// files: File objects to start the upload with, or already-read files ({ name, type, size, lastModified, readText, readPages },
// e.g. a Canvas file Cordia read on the server).
// text, title: text to start Paste with (e.g. an imported Doc), and the guide's name for it.
// folderId: the class the guide goes in; without one, the open class page or class-scoped chat's class (lib/sheetClass.mjs).
// url: a link to start Link with.
// notice: a line shown in the sheet (above the text in Paste), e.g. that an imported page came in only in part.
// create: build straight away, exactly as if Create were pressed (the composer's "make a guide").
export function openNewSheet(mode = '', { files, text, title, url, folderId, notice = '', create = false } = {}) {
  if (typeof window === 'undefined') return;
  const classId = defaultSheetClass({ explicit: folderId, pathname: window.location.pathname, scope: getSheetScopeClass() });
  window.dispatchEvent(new CustomEvent(NEW_SHEET_EVENT, { detail: { mode, files, text, title, url, folderId: classId, notice, create } }));
}

// The student signed out on purpose (or the account is gone): the sheet closes and a recording in it ends. An expired
// sign-in never calls this, so it can't cost a student their lecture.
export const END_SHEET_EVENT = 'cordia:end-sheet';
export function endNewSheet() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(END_SHEET_EVENT));
}

// A sign-out's Upload now: a recording in progress stops first and puts all it has on this device, so the upload sends the
// whole of it. Never waits long: the sign-out goes on either way.
export const STOP_RECORDING_EVENT = 'cordia:stop-recording';
export function stopRecording() {
  const waits = [];
  window.dispatchEvent(new CustomEvent(STOP_RECORDING_EVENT, { detail: { waits } }));
  return Promise.race([Promise.allSettled(waits), new Promise(resolve => setTimeout(resolve, 5000))]);
}

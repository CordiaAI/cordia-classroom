import { getUserId } from './api';
import { ChunkUploader, claimRecording, forgetRecording, holdRecording, isSaving, keepText, keptText, unsentRecordings } from './lectureUploads';
import { fallbackTitle, mergedSegments, transcriptText } from './lectureText.mjs';
import { localDate, saveLecture, saveTranscriptNote } from './lectures';
import { dropDraft } from './notesDraft';

// Unsent lecture recordings (TU4a round 6, Jude): "never delete them. Tie each one to its account, and never show or
// upload it while a different account is signed in." A recording's chunks wait in IndexedDB (lib/lectureUploads.js)
// with their owner. The owner is asked at a click sign-out (lib/signOut.js) and at the next sign-in
// (components/RecordingsPrompt.js); Upload now sends the chunks through the same endpoint a live recording uses
// (POST /api/lectures/chunk), then saves the words as a lecture (POST /api/lectures/save), as finishing a recording does.

export async function countUnsent(owner = getUserId(), options) {
  return (await unsentRecordings(owner, options)).length;
}

// Uploads every unsent recording of `owner`, only while `owner` is signed in (ChunkUploader checks before each chunk).
// only: just this recording (its id). Resolves { uploaded, saved, missing, elsewhere, lectureId }: recordings sent,
// lectures saved (lectureId: the last one's), noted: too little speech for a lecture, typed notes saved in Notes, chunks still waiting here, and
// recordings another tab is working on (round 7: each recording is claimed by one tab, so it is sent and transcribed
// once, with two tabs open; the chunks are read again under the claim, so a tab that finished it first leaves
// nothing to send). The lecture is saved with the recording's id, which the server answers once (lib/server/lectureLibrary.mjs).
export async function uploadUnsent(owner = getUserId(), { includeLive = false, onProgress, only = '', quietMs } = {}) {
  const result = { uploaded: 0, saved: 0, missing: 0, elsewhere: 0, noted: 0, lectureId: '' };
  if (!owner || getUserId() !== owner) return result;
  const recordings = (await unsentRecordings(owner, { includeLive, quietMs })).filter(item => !only || item.recordingId === only);
  for (const [index, { recordingId, chunks: listed }] of recordings.entries()) {
    if (getUserId() !== owner) { result.missing += listed.length || 1; continue; }
    const release = await claimRecording(recordingId);
    if (!release) { result.elsewhere += 1; continue; }
    try {
      const fresh = (await unsentRecordings(owner, { includeLive: true })).find(item => item.recordingId === recordingId);
      if (isSaving(recordingId)) { result.elsewhere += 1; continue; } // this page is already making it a lecture
      if (!fresh) continue; // another tab sent it between the list and the claim
      const letGo = holdRecording(recordingId, { saving: true });
      try { await sendRecording({ owner, recordingId, chunks: fresh.chunks, text: fresh.text, result, onProgress: () => onProgress?.({ index, total: recordings.length }) }); } finally { letGo(); }
    } finally { release(); }
  }
  return result;
}

async function sendRecording({ owner, recordingId, chunks, text, result, onProgress }) {
  onProgress?.();
  // The words it already had when it stopped, then those of the chunks still here.
  let segments = text?.segments || [];
  const startedAt = text?.startedAt || chunks[0]?.savedAt || text?.savedAt || Date.now();
  const durationMs = Math.max(Number(text?.durationMs) || 0, ...chunks.map(chunk => (Number(chunk.startMs) || 0) + (Number(chunk.durationMs) || 0)));
  const uploader = new ChunkUploader({
    recordingId,
    owner,
    keepAudio: false,
    claim: false, // claimed by the caller
    onText: ({ seq, startMs, text: words }) => {
      if (!words) return undefined;
      segments = [...segments.filter(item => item.seq !== seq), { seq, start_ms: Math.round(startMs), text: words }];
      return keepText({ recordingId, owner, segments, notes: text?.notes, folderId: text?.folderId, source: text?.source, durationMs, startedAt });
    },
  });
  chunks.forEach(chunk => uploader.enqueue(chunk));
  const done = await uploader.drained({ timeoutMs: Math.max(60000, chunks.length * 15000) });
  uploader.dispose();
  if (!done.ok) { result.missing += done.missing || 0; return; }
  if (getUserId() !== owner) { result.missing += 1; return; }
  result.uploaded += 1;
  const transcript = transcriptText(segments);
  if (transcript.length < 40) {
    // No lecture to put the typed notes in: they go to Notes, or stay here for another try.
    const notes = String(text?.notes || '').trim();
    if (notes) {
      const noteId = await saveTranscriptNote({ title: fallbackTitle(new Date(startedAt)), transcript: `My notes:\n${notes}${transcript ? `\n\nTranscript:\n${transcript}` : ''}`, folderId: text.folderId });
      if (!noteId) { result.missing += 1; return; }
      result.noted += 1;
      dropDraft(text.notes);
    }
    await forgetRecording(recordingId);
    return;
  }
  const timed = mergedSegments(segments);
  const lecture = {
    title: fallbackTitle(new Date(startedAt)),
    transcript,
    segments: timed.map(({ start_ms, text }) => ({ start_ms, text })),
    duration_ms: durationMs,
    source: text?.source || 'recording',
    my_notes: text?.notes || '',
    ...(text?.folderId ? { folder_id: text.folderId } : {}),
    recording_id: recordingId,
    lecture_date: localDate(new Date(startedAt)),
    classes: [],
  };
  let saved = await saveLecture(lecture);
  // Already a lecture, made from the parts that were ready ("Make guide from what's done"), and more was transcribed just
  // now: the server keeps the first as it is, so the whole recording becomes one of its own.
  if (saved?.duplicate && (chunks.length || text?.more)) {
    await keepText({ recordingId, owner, segments, notes: text?.notes, folderId: text?.folderId, source: text?.source, durationMs, startedAt, more: true }); // should this save fail
    saved = await saveLecture({ ...lecture, recording_id: `${recordingId}-all` });
  }
  if (!saved || saved.failed) { result.missing += 1; return; } // its words stay here for another try
  result.saved += 1;
  result.lectureId = saved.lecture?.id || '';
  dropDraft(text?.notes);
  // Still being recorded (a sign-out's Upload now) and more was said meanwhile: that stays, for the whole one.
  const sent = new Set(segments.map(item => item.seq));
  const now = await keptText(recordingId, owner);
  if (now?.segments.some(item => !sent.has(item.seq))) await keepText({ ...now, more: true });
  else await forgetRecording(recordingId);
}

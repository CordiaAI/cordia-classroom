import { getUserId } from './api';
import { ChunkUploader, claimRecording, unsentRecordings } from './lectureUploads';
import { fallbackTitle, mergedSegments, transcriptText } from './lectureText.mjs';
import { localDate, saveLecture } from './lectures';

// Unsent lecture recordings (TU4a round 6, Jude): "never delete them. Tie each one to its account, and never show or
// upload it while a different account is signed in." A recording's chunks wait in IndexedDB (lib/lectureUploads.js)
// with their owner. The owner is asked at a click sign-out (lib/signOut.js) and at the next sign-in
// (components/RecordingsPrompt.js); Upload now sends the chunks through the same endpoint a live recording uses
// (POST /api/lectures/chunk), then saves the words as a lecture (POST /api/lectures/save), as finishing a recording does.

export async function countUnsent(owner = getUserId(), options) {
  return (await unsentRecordings(owner, options)).length;
}

// Uploads every unsent recording of `owner`, only while `owner` is signed in (ChunkUploader checks before each chunk).
// Resolves { uploaded, saved, missing, elsewhere }: recordings sent, lectures saved, chunks still waiting here, and
// recordings another tab is working on (round 7: each recording is claimed by one tab, so it is sent and transcribed
// once, with two tabs open; the chunks are read again under the claim, so a tab that finished it first leaves
// nothing to send). The lecture is saved with the recording's id, which the server answers once (lib/server/lectureLibrary.mjs).
export async function uploadUnsent(owner = getUserId(), { includeLive = false, onProgress } = {}) {
  const result = { uploaded: 0, saved: 0, missing: 0, elsewhere: 0 };
  if (!owner || getUserId() !== owner) return result;
  const recordings = await unsentRecordings(owner, { includeLive });
  for (const [index, { recordingId, chunks: listed }] of recordings.entries()) {
    if (getUserId() !== owner) { result.missing += listed.length; continue; }
    const release = await claimRecording(recordingId);
    if (!release) { result.elsewhere += 1; continue; }
    try {
      const fresh = (await unsentRecordings(owner, { includeLive: true })).find(item => item.recordingId === recordingId);
      if (!fresh) continue; // another tab sent it between the list and the claim
      await sendRecording({ owner, recordingId, chunks: fresh.chunks, result, onProgress: () => onProgress?.({ index, total: recordings.length }) });
    } finally { release(); }
  }
  return result;
}

async function sendRecording({ owner, recordingId, chunks, result, onProgress }) {
  onProgress?.();
  const segments = [];
  const uploader = new ChunkUploader({
    recordingId,
    owner,
    keepAudio: false,
    claim: false, // claimed by the caller
    onText: ({ seq, startMs, text }) => { if (text) segments.push({ seq, start_ms: Math.round(startMs), text }); },
  });
  chunks.forEach(chunk => uploader.enqueue(chunk));
  const done = await uploader.drained({ timeoutMs: Math.max(60000, chunks.length * 15000) });
  uploader.dispose();
  if (!done.ok) { result.missing += done.missing || 0; return; }
  result.uploaded += 1;
  const transcript = transcriptText(segments);
  if (transcript.length < 40 || getUserId() !== owner) return;
  const timed = mergedSegments(segments);
  const first = chunks[0];
  const saved = await saveLecture({
    title: fallbackTitle(new Date(first.savedAt || Date.now())),
    transcript,
    segments: timed.map(({ start_ms, text }) => ({ start_ms, text })),
    duration_ms: chunks.reduce((sum, chunk) => sum + (Number(chunk.durationMs) || 0), 0),
    source: 'recording',
    recording_id: recordingId,
    lecture_date: localDate(new Date(first.savedAt || Date.now())),
    classes: [],
  });
  if (saved && !saved.failed) result.saved += 1;
}

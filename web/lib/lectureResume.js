import { getUserId } from './api';
import { ChunkUploader, unsentRecordings } from './lectureUploads';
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
// Resolves { uploaded, saved, missing }: recordings sent, lectures saved, chunks still waiting here.
export async function uploadUnsent(owner = getUserId(), { includeLive = false, onProgress } = {}) {
  const result = { uploaded: 0, saved: 0, missing: 0 };
  if (!owner || getUserId() !== owner) return result;
  const recordings = await unsentRecordings(owner, { includeLive });
  for (const [index, { recordingId, chunks }] of recordings.entries()) {
    if (getUserId() !== owner) { result.missing += chunks.length; continue; }
    onProgress?.({ index, total: recordings.length });
    const segments = [];
    const uploader = new ChunkUploader({
      recordingId,
      owner,
      keepAudio: false,
      onText: ({ seq, startMs, text }) => { if (text) segments.push({ seq, start_ms: Math.round(startMs), text }); },
    });
    chunks.forEach(chunk => uploader.enqueue(chunk));
    const done = await uploader.drained({ timeoutMs: Math.max(60000, chunks.length * 15000) });
    uploader.dispose();
    if (!done.ok) { result.missing += done.missing || 0; continue; }
    result.uploaded += 1;
    const transcript = transcriptText(segments);
    if (transcript.length < 40 || getUserId() !== owner) continue;
    const timed = mergedSegments(segments);
    const first = chunks[0];
    const saved = await saveLecture({
      title: fallbackTitle(new Date(first.savedAt || Date.now())),
      transcript,
      segments: timed.map(({ start_ms, text }) => ({ start_ms, text })),
      duration_ms: chunks.reduce((sum, chunk) => sum + (Number(chunk.durationMs) || 0), 0),
      source: 'recording',
      lecture_date: localDate(new Date(first.savedAt || Date.now())),
      classes: [],
    });
    if (saved && !saved.failed) result.saved += 1;
  }
  return result;
}

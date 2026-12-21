// How much each part of a recording (and each piece of an uploaded file) overlaps the one before it. Shared by the
// recorder / file splitter (browser) and the minute meter (server), so overlapped audio is charged once.
export const OVERLAP_MS = 2000;

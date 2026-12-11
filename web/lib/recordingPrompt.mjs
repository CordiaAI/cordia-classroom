// The unsent-recordings prompt's words (TU4a round 6, Jude): "You have 1 recording that hasn't uploaded. Upload now /
// Keep it for next time I sign in" at a sign-out, and Upload now / Later at the owner's next sign-in.
export function unsentLine(count) {
  const n = Math.max(0, Math.round(Number(count) || 0));
  return n === 1 ? "You have 1 recording that hasn't uploaded." : `You have ${n} recordings that haven't uploaded.`;
}

export function keepLabel(count) {
  return Number(count) === 1 ? 'Keep it for next time I sign in' : 'Keep them for next time I sign in';
}

export function uploadedLine({ saved = 0, uploaded = 0, missing = 0, elsewhere = 0 } = {}) {
  if (missing > 0) return "Some of it couldn't upload yet. It stays saved here for next time you sign in.";
  if (saved === 1) return 'Uploaded. Your lecture is in Lectures.';
  if (saved > 1) return `Uploaded. ${saved} lectures are in Lectures.`;
  if (uploaded) return 'Uploaded. There was too little speech to make a lecture.';
  return elsewhere > 0 ? 'Another tab is already uploading it.' : 'Nothing was left to upload.';
}

// A click sign-out where Upload now did not finish (server down, an expired sign-in): said before the sign-out goes on.
export const keptLine = () => "Couldn't upload. It's kept for next time you sign in.";

// The Delete account confirm (Jude): said only when this account has unsent recordings on this device.
export function deleteNote(count) {
  const n = Math.max(0, Math.round(Number(count) || 0));
  if (!n) return '';
  return n === 1 ? 'Your 1 unsent recording on this device will also be deleted.' : `Your ${n} unsent recordings on this device will also be deleted.`;
}

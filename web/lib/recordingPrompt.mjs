// The unsent-recordings prompt's words (TU4a round 6, Jude): "You have 1 recording that hasn't uploaded. Upload now /
// Keep it for next time I sign in" at a sign-out, and Upload now / Later at the owner's next sign-in.
export function unsentLine(count) {
  const n = Math.max(0, Math.round(Number(count) || 0));
  return n === 1 ? "You have 1 recording that hasn't uploaded." : `You have ${n} recordings that haven't uploaded.`;
}

export function keepLabel(count) {
  return Number(count) === 1 ? 'Keep it for next time I sign in' : 'Keep them for next time I sign in';
}

export function uploadedLine({ saved = 0, uploaded = 0, missing = 0 } = {}) {
  if (missing > 0) return "Some of it couldn't upload yet. It stays saved here for next time you sign in.";
  if (saved === 1) return 'Uploaded. Your lecture is in Lectures.';
  if (saved > 1) return `Uploaded. ${saved} lectures are in Lectures.`;
  return uploaded ? 'Uploaded. There was too little speech to make a lecture.' : 'Nothing was left to upload.';
}

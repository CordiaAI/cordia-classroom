import { useEffect, useRef, useState } from 'react';
import AvatarPhoto from './AvatarPhoto';
import { toasts } from '../lib/toasts';
import { UNDO_MS } from '../lib/toastHost.mjs';
import { AVATAR_ACCEPT } from '../lib/avatar.mjs';
import { prepareAvatar, removeAvatar, uploadAvatar } from '../lib/avatarUpload.js';
import { avatarPath, keepAvatarLink, setAvatarPath, useAvatar } from '../lib/useAvatar';

// The profile photo in Settings › Account: the avatar (tap it to pick a photo) and Upload or Change / Remove under
// the name. The new photo showing is the confirmation; a screen reader hears it through `said`.
// Order shown everywhere: the student's own photo, their Google photo, their initials (lib/useAvatar.js).
// Remove takes the photo off at once with an Undo; the stored file is deleted when the Undo's window ends.
let uploading = false;
let removal = 0; // the latest Remove: only it may delete the stored file when its Undo window ends
let skipped = false; // a removal whose delete waited for an upload that then failed

export function AccountPhotoButton({ initials, inputRef, busy }) {
  const { own, google } = useAvatar();
  const label = own || google ? 'Change your photo' : 'Add a photo';
  return (
    <button type="button" className="me-avatar" aria-label={label} aria-busy={busy || undefined} disabled={busy}
      onClick={() => inputRef.current?.click()}>
      <AvatarPhoto><span aria-hidden="true">{initials}</span></AvatarPhoto>
    </button>
  );
}

export function useAccountPhoto() {
  const inputRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  // "Uploading…" only once the upload has taken 300 ms, so a quick one never flashes it; the trigger is off at once.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!busy) { setSlow(false); return undefined; }
    const timer = setTimeout(() => setSlow(true), 300);
    return () => clearTimeout(timer);
  }, [busy]);
  const { own } = useAvatar();

  async function choose(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    setSaid('');
    uploading = true;
    try {
      const blob = await prepareAvatar(file);
      const stored = await uploadAvatar(blob, avatarPath());
      keepAvatarLink(stored);
      setAvatarPath(stored.path);
      setSaid('Photo updated');
    } catch (error) {
      toasts.problem(error?.message || "The photo didn't upload. Try again.");
      // A removed photo whose delete waited on this upload goes now.
      if (skipped && !avatarPath()) removeAvatar().catch(() => {});
    } finally {
      skipped = false;
      uploading = false;
      setBusy(false);
    }
  }

  function remove() {
    const previous = avatarPath();
    if (!previous) return;
    setAvatarPath(null);
    // The stored file goes when the Undo's window ends, or when the page is hidden first (closing the tab).
    const mine = ++removal;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.removeEventListener('pagehide', finish);
      // A newer Remove owns the delete now (its photo may still be undone). A new photo chosen meanwhile already
      // replaced this one in storage (the upload clears older photos); one still uploading decides when it ends.
      if (mine !== removal || avatarPath()) return;
      if (uploading) { skipped = true; return; }
      removeAvatar().catch(error => toasts.problem(error.message));
    };
    window.addEventListener('pagehide', finish);
    toasts.undo({
      title: 'Your photo', verb: 'removed', text: 'Photo removed', ms: UNDO_MS,
      onUndo: () => { done = true; window.removeEventListener('pagehide', finish); setAvatarPath(previous); },
      onFinal: finish,
    });
  }

  const input = (
    <>
      <input ref={inputRef} type="file" accept={AVATAR_ACCEPT} hidden onChange={choose} />
      <span className="sr-only" role="status">{said}</span>
    </>
  );
  return { inputRef, busy, slow, own, choose, remove, input };
}

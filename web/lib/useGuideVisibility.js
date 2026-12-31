import { useState } from 'react';
import { copyText, copyWhenReady, guideLink, setGuideVisibility } from './guideSharing';

// Changing who can see a guide, for the visibility chip and the "Share with your class" suggestion. The server
// decides: the first public or link share answers honor_code_required, and `asking` says which one is waiting on the
// Honor Code sheet (components/PublishSheet.js).
export default function useGuideVisibility({ guide, onChange, onToast }) {
  const [asking, setAsking] = useState(null); // 'public' | 'link' while the Honor Code sheet is open

  async function send(changes) {
    const { result, honor, error } = await setGuideVisibility(guide.id, changes);
    if (honor) { setAsking(changes.visibility); return null; }
    if (error) { onToast?.(error); return null; }
    return result;
  }

  async function apply(changes, message) {
    const result = await send(changes);
    if (!result) return false;
    onChange?.(result);
    if (result.review_status === 'held') onToast?.('Held for review');
    else if (message) onToast?.(message(result));
    return true;
  }

  function sayCopied(ok) {
    onToast?.(ok ? 'Link copied. Anyone with it can see this guide' : `Couldn't copy it. The link is ${guideLink(guide.id)}`);
  }

  // Sharing by link hands over the link in the same step. Nothing is copied unless the guide really is shared: not
  // while the Honor Code is waiting, not after an error, and not when it is held for review.
  async function shareLink(changes = {}) {
    const sent = send({ visibility: 'link', ...changes });
    const copied = copyWhenReady(sent.then(result => {
      if (!result || result.review_status === 'held') throw new Error('not shared');
      return guideLink(guide.id);
    }));
    const result = await sent;
    if (!result) return false;
    onChange?.(result);
    if (result.review_status === 'held') onToast?.('Held for review');
    else sayCopied(await copied);
    return true;
  }

  async function copyLink() {
    sayCopied(await copyText(guideLink(guide.id)));
  }

  return { asking, setAsking, apply, shareLink, copyLink };
}

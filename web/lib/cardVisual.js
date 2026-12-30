// "Make a visual" on a flashcard: Claude's visuals engine (/api/visual, purpose 'card') draws one diagram from the
// card's side, or from what the student typed, with the same rules, fact check, cache and monthly visuals as every
// other visual. It comes back as two files, the light drawing (also the one printed) and the dark one.
import { authHeaders } from './api';
import { isCardImage } from './cardImageUrl.mjs';
import { cardVisualAsk } from './cardPictures.mjs';
import { cardAccount, crisisArrived } from './crisisCard.mjs';
import { crisisShown } from './crisisStay.mjs';

// Whether this account gets the button: only accounts on Claude's engine (VISUAL_CLAUDE_USERS, or everyone with
// VISUAL_ENGINE=claude) with visuals set up. Asked once per signed-in account; a failed check is asked again next time.
let checked = null;
export function cardVisualsOn() {
  const headers = authHeaders();
  const who = headers.Authorization || '';
  if (!checked || checked.who !== who) {
    const answer = fetch('/api/visual', { headers, cache: 'no-store' })
      .then(response => (response.ok ? response.json() : null))
      .then(data => {
        if (!data) throw new Error('unchecked');
        return Boolean(data.enabled && data.engine === 'claude');
      })
      .catch(() => {
        if (checked?.answer === answer) checked = null;
        return false;
      });
    checked = { who, answer };
  }
  return checked.answer;
}

// -> { image, dark, alt, left }, { crisis: the 988 reply } when what they typed to draw was a crisis message, or throws with a
// message for the student.
export async function makeCardVisual({ side, other, prompt, redraw = 0 }) {
  const ask = cardVisualAsk({ side, other, prompt });
  if (ask.text.length < 3) throw new Error('Write this side of the card first, or say what to draw.');
  const asked = cardAccount();
  const response = await fetch('/api/visual', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ ...ask, theme: 'light', purpose: 'card', ...(redraw ? { redraw } : {}) }),
  }).catch(() => null);
  const data = response ? await response.json().catch(() => ({})) : {};
  if (response?.status === 402) throw new Error("You've used this month's visuals.");
  if (!response?.ok) throw new Error(typeof data.detail === 'string' ? data.detail : "The visual couldn't be made. Try again.");
  if (data.status === 'crisis' && data.reply) {
    crisisShown();
    crisisArrived(asked); // and it follows them if they closed the window (lib/crisisCard.mjs)
    return { crisis: data.reply };
  }
  const visual = data.status === 'ok' ? data.visuals?.[0] : null;
  if (!visual || !isCardImage(visual.url)) throw new Error("That one couldn't be drawn. Try again, or say what to draw.");
  return { image: visual.url, dark: isCardImage(visual.darkUrl) ? visual.darkUrl : '', alt: data.alt || '', left: data.left };
}

// How many visuals this account has left this month (the bulk "Make visuals" caps itself by it). null when unknown.
export async function visualsLeft() {
  const response = await fetch('/api/visual', { headers: authHeaders(), cache: 'no-store' }).catch(() => null);
  const data = response?.ok ? await response.json().catch(() => null) : null;
  return data?.enabled && typeof data.left === 'number' ? { left: data.left, limit: data.limit } : null;
}

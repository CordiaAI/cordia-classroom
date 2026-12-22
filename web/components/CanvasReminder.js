import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { canvasStatus } from '../lib/canvas';
import { studentSet } from '../lib/browserStore.mjs';
import { toasts } from '../lib/toasts';

const SEEN = 'cordiaCanvasReminder';

// Once per session: a token that expires within 7 days, or one Canvas rejected. It is said through the app's one
// toast host (components/ToastHost.js), in its one fixed slot, so it never sits over a page header or the composer.
// Checking status also lets the server start its 6-hour sync.
export default function CanvasReminder() {
  const router = useRouter();

  useEffect(() => {
    let seen = '';
    try { seen = sessionStorage.getItem(SEEN) || ''; } catch { /* storage blocked */ }
    if (seen) return;
    canvasStatus().then(status => {
      if (!status) return;
      try { studentSet('session', SEEN, '1'); } catch { /* storage blocked */ }
      if (router.pathname === '/settings') return; // already where the token is managed
      if (status.status === 'needs_reconnect') toasts.say('Canvas needs to be reconnected. Do it in Settings, Connectors.');
      else if (status.connected && status.remind) toasts.say(`${status.expires_in_days === 0 ? 'Your Canvas token expires today' : `Your Canvas token expires in ${status.expires_in_days} day${status.expires_in_days === 1 ? '' : 's'}`}. Renew it in Settings, Connectors.`);
    });
  }, []);

  return null;
}

import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import { MessageCircle } from 'lucide-react';
import { walkthroughEvent } from '../lib/walkthrough';
import { shellOnPhone, useShellSwitch } from '../lib/useNewShell';
import { phoneTutorHref } from '../lib/chats';
import { pageGuideId } from '../lib/shellTools.mjs';

// The Tutor, one tap away on every page: a glass bubble in the bottom-right corner.
// Wide screens open it beside the page; phones open the chat home on this page's guide (the full Tutor page with the
// new shell's switch off).
export default function TutorBubble() {
  const router = useRouter();
  // In the new shell the class page's own composer is the Tutor there (components/ClassProject.js).
  const shell = useShellSwitch();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onVisibility = event => setOpen(Boolean(event.detail?.open));
    window.addEventListener('cordia:tutor-visibility', onVisibility);
    return () => window.removeEventListener('cordia:tutor-visibility', onVisibility);
  }, []);

  // The Tutor page, the chat home and a chat show the Tutor themselves.
  if (['/tutor', '/home', '/chat/[id]'].includes(router.pathname) || (shell && router.pathname === '/folder/[id]') || open) return null;

  function show() {
    walkthroughEvent('ask');
    if (shellOnPhone()) phoneTutorHref(pageGuideId(router.pathname, router.query)).then(href => router.push(href));
    else if (window.matchMedia('(max-width: 767px)').matches) router.push('/tutor');
    else window.dispatchEvent(new Event('cordia:tutor-toggle'));
  }

  return (
    <button type="button" className="c-tutor-bubble" onClick={show} aria-label="Open Tutor" aria-controls="cordia-tutor-drawer" data-spot="nav-tutor">
      <MessageCircle size={24} strokeWidth={1.75} aria-hidden="true" />
      <span className="c-tutor-bubble-label">Tutor</span>
    </button>
  );
}

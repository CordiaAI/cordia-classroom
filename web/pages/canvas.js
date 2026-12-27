import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { CANVAS_HREF } from '../lib/moved.mjs';

// The Canvas page is gone: classes and their files are on each class page, and connecting, syncing and choosing classes
// are in Settings. Old links (and the backend's) open that; the page's old Calendar tab opens the Calendar.
export default function CanvasMoved() {
  const router = useRouter();
  useEffect(() => { if (router.isReady) router.replace(router.query.tab === 'calendar' ? '/calendar' : CANVAS_HREF); }, [router.isReady]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

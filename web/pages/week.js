import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { WEEK_HREF } from '../lib/moved.mjs';

// Your week is part of Today: old links (and the Tutor's, backend/routers/chat.py WEEK_LINK) open its planner there.
export default function WeekMoved() {
  const router = useRouter();
  useEffect(() => { if (router.isReady) router.replace(WEEK_HREF); }, [router.isReady]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

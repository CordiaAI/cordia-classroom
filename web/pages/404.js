import { useEffect, useState } from 'react';
import Link from 'next/link';
import { BookOpen, House, Search } from 'lucide-react';
import PublicPage from '../components/PublicPage';
import { getToken } from '../lib/api';
import { pageTitle } from '../lib/pageTitle';

// An unknown address: say so in the app's own type, and offer a way back (Next's default 404 was
// a bare line in a different font with no links). Signed out it sits in the public frame, with public places to go;
// signed in it sits in the app (pages/_app.js makes the same choice).
export default function NotFound() {
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => { setSignedIn(Boolean(getToken())); }, []);
  function openSearch() {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true, bubbles: true }));
  }
  const body = (
    <div className="c-page c-empty not-found">
      <p className="c-meta not-found-code">404</p>
      <h1 className="c-title">This page isn’t here</h1>
      <p className="c-meta not-found-why">The link may be old, or the page was moved or deleted.</p>
      <div className="c-row c-row--wrap not-found-actions">
        {signedIn ? (
          <>
            <Link href="/dashboard" className="c-btn c-btn--primary"><House size={20} strokeWidth={1.75} aria-hidden="true" />Dashboard</Link>
            <Link href="/library" className="c-btn c-btn--secondary"><BookOpen size={20} strokeWidth={1.75} aria-hidden="true" />Library</Link>
            <button type="button" className="c-btn c-btn--quiet" onClick={openSearch}><Search size={20} strokeWidth={1.75} aria-hidden="true" />Search</button>
          </>
        ) : (
          <>
            <Link href="/" className="c-btn c-btn--primary"><House size={20} strokeWidth={1.75} aria-hidden="true" />Home</Link>
            <Link href="/mission" className="c-btn c-btn--secondary"><BookOpen size={20} strokeWidth={1.75} aria-hidden="true" />What Cordia does</Link>
          </>
        )}
      </div>
      <style jsx>{`
        .not-found { min-height: 50vh; align-content: center; }
        .not-found-code { margin: 0; font: 600 0.9375rem/1 var(--font-sans); letter-spacing: 0.08em; }
        .not-found-why { margin: 0; font-size: 1rem; }
        .not-found-actions { justify-content: center; }
      `}</style>
    </div>
  );
  if (signedIn) return body;
  return <PublicPage path="/404" title={pageTitle('Page not found')} description="This page isn’t on Cordia Classroom.">{body}</PublicPage>;
}

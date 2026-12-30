import { useEffect, useState } from 'react';
import Link from 'next/link';
import AcademicInfinityMark from './AcademicInfinityMark';
import BrandName from './BrandName';
import Faq from './Faq';
import SeoHead from './SeoHead';
import { getToken } from '../lib/api';
import { sweepShared } from '../lib/returnTo.mjs';
import { ENTITY_LINE } from '../lib/brand.mjs';
import { USE_CASES, useCasePath } from '../lib/useCases/index.mjs';
import { COMPARISONS, comparisonPath } from '../lib/comparisons/index.mjs';
import { PUBLISHED_GUIDES } from '../lib/guides/index.mjs';

// Shared frame for the signed-out pages: clouds, wordmark, and three links. The head (title,
// description, canonical, social tags, JSON-LD) comes from the page list in lib/publicPages.mjs;
// a page with questions passes them as `faq` and gets the visible list and its FAQPage markup.
// Pages outside that list (shared guides, invites) still pass their own title and description.
// `faqInPage` means the page places <Faq> itself (use-case pages put it before their call to action).
// `jsonLd` is a comparison page's own JSON-LD (lib/comparisons/), read by its getStaticProps.
// `article` is a draft guide's Article markup (components/GuideArticle.js); published guides get theirs from the page list.
export default function PublicPage({ path = '/', faq = null, faqInPage = false, title = '', description = '', article = null, jsonLd = null, backdrop = '', children }) {
  // Signed-in visitors get a way back into the app instead of "Sign in".
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => { setSignedIn(Boolean(getToken())); sweepShared(); }, []);
  return (
    <>
      <SeoHead path={path} faq={faq} title={title} description={description} article={article} jsonLd={jsonLd} />
      <div className={'public' + (backdrop ? ' public--photo' : '')} style={backdrop ? { '--public-photo': `url('${backdrop}')` } : { '--public-backdrop': "url('/classroom-clouds.webp')" }}>
        <header className={'public-nav' + (signedIn ? ' is-signed-in' : '')}>
          <Link href="/" className="public-brand" aria-label="Cordia Classroom home"><AcademicInfinityMark className="public-mark" title="Cordia Classroom" /><span><BrandName /></span></Link>
          <nav aria-label="Public">
            <Link href="/mission#features">Features</Link>
            <Link href="/pricing">Pricing</Link>
            {signedIn
              ? <Link href="/dashboard" className="public-signin">Open Cordia</Link>
              : <Link href="/login" className="public-signin">Sign in</Link>}
          </nav>
        </header>
        <main className="public-main">
          {children}
          {faq && !faqInPage && <Faq items={faq} />}
        </main>
        <footer className="public-footer">
          <p className="public-entity">{ENTITY_LINE}</p>
          <nav aria-label="Site">
            <Link href="/mission">Mission</Link>
            <Link href="/pricing">Pricing</Link>
            <Link href="/instructors">For instructors</Link>
            <Link href="/install-extension">Get the Chrome extension</Link>
            {/* The guides index is linked once a guide is published (it stays noindex until then). */}
            {PUBLISHED_GUIDES.length > 0 && <Link href="/guides">Guides</Link>}
            <Link href="/connect/claude">Use with Claude</Link>
            <Link href="/copyright">Copyright and takedowns</Link>
            <Link href="/privacy">Privacy</Link>
            <Link href="/terms">Terms</Link>
            <Link href="/honor-code">Honor code</Link>
          </nav>
          <nav aria-label="Use Cordia for" className="public-footer-group">
            <span className="public-footer-label">Use Cordia for</span>
            {USE_CASES.map(page => <Link key={page.slug} href={useCasePath(page)}>{page.footerLabel}</Link>)}
            {COMPARISONS.map(page => <Link key={page.slug} href={comparisonPath(page)}>{page.footerLabel}</Link>)}
          </nav>
        </footer>
      </div>
      <style jsx global>{`
        .public { min-height: 100vh; background:var(--surface-card); color: var(--ink); }
        .public--photo { position: relative; isolation: isolate; background: var(--canvas) var(--public-photo) center / cover no-repeat fixed; }
        .public--photo::before { content: ''; position: fixed; inset: 0; z-index: -1; background: var(--photo-veil); pointer-events: none; }
        .public--photo .public-nav { background: var(--glass-shell, var(--surface-card)); }
        .public--photo .auth, .public--photo .c-card { -webkit-backdrop-filter: blur(20px) saturate(140%); backdrop-filter: blur(20px) saturate(140%); }
        .public-nav { position: sticky; top: 0; z-index: 10; display: flex; align-items: center; justify-content: space-between; gap: 16px; height: 64px; padding: 0 24px; background: var(--surface-card); border-bottom: 1px solid var(--hairline); -webkit-backdrop-filter: blur(24px) saturate(160%); backdrop-filter: blur(24px) saturate(160%); }
        .public-brand { display: inline-flex; align-items: center; gap: 14px; color: var(--ink); text-decoration: none; }
        .public-brand > span { display: inline-flex; align-items: center; height: 28px; padding-left: 14px; border-left: 1px solid var(--line); font: 400 1.375rem/1 var(--font-sans); letter-spacing: 0.02em; }
        .public-brand:hover { text-decoration: none; }
        .public-mark { width: 30px; height: 26px; object-fit: contain; }
        .public-nav nav { display: flex; align-items: center; gap: 4px; }
        .public-nav nav a { display: inline-flex; align-items: center; height: 40px; padding: 0 14px; border-radius:999px; color: var(--ink); font:600 var(--fs-15)/1 var(--font-sans); text-decoration: none; }
        .public-nav nav a:hover { background: var(--lift-pane); box-shadow: var(--lg-highlight); text-decoration: none; }
        .public-nav nav a.public-signin { background: var(--olive); color: var(--on-olive); }
        .public-main { width: min(1120px, 100%); margin: 0 auto; padding: 48px 24px 80px; }
        .public-doc { color: var(--text-secondary); }
        .public-footer { border-top: 1px solid var(--hairline); padding: 24px; }
        .public-footer nav { width: min(1120px, 100%); margin: 0 auto; display: flex; flex-wrap: wrap; gap: 8px 24px; }
        .public-footer .public-footer-group { margin-top: 12px; }
        .public-footer-label { color: var(--ink); font: 600 var(--fs-13)/1.5 var(--font-sans); }
        .public-entity { width: min(1120px, 100%); margin: 0 auto 12px; color: var(--muted); font: 500 var(--fs-13)/1.5 var(--font-sans); }
        .public-footer a { color: var(--muted); font: 500 var(--fs-13)/1.5 var(--font-sans); text-decoration: none; }
        .public-footer a:hover { color: var(--ink); }
        /* Phones: Features, Pricing and Sign in all fit; the word beside the mark goes first when there isn't room. */
        @media (max-width: 600px) { .public-nav { gap: 8px; padding: 0 12px; } .public-brand { gap: 10px; min-width: 44px; min-height: 44px; } .public-brand > span { padding-left: 10px; font-size: 1.25rem; } .public-nav nav { gap: 0; } .public-nav nav a { height: 44px; padding: 0 9px; font-size: 0.875rem; white-space: nowrap; } .public-nav nav a.public-signin { margin-left: 4px; padding: 0 13px; } .public-main { padding: 32px 16px 64px; } .public-footer { padding: 20px 16px; } }
        @media (max-width: 379px) { .public-brand > span { display: none; } }
        @media (max-width: 419px) { .public-nav.is-signed-in .public-brand > span { display: none; } }
      `}</style>
    </>
  );
}

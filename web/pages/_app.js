import '../styles/globals.css';
import '../styles/study.css';
import '../styles/classroom.css';
import '../styles/system.css';
import '../styles/legacy-shell.css';
import '../styles/refine.css';
import '../styles/tokens.css';
import '../styles/glass.css';
import '../styles/glass-buttons.css';
import '../styles/glass-menus.css';
import '../styles/assistant.css';
import '../styles/motion.css';
import '../styles/controls-motion.css';
import '../styles/cursor.css';
import '../styles/phone.css';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { syncServerCopies } from '../lib/serverSync';
import { showConnectedAppSets } from '../lib/guideJobs';
import { routeTitle } from '../lib/pageTitle';
import { ROBOTS_NOINDEX, isAppRoute } from '../lib/publicPages.mjs';
import { landingFor, recordTouch } from '../lib/attribution.mjs';
import { USE_CASES, useCasePath } from '../lib/useCases/index.mjs';
import { COMPARISONS, comparisonPath } from '../lib/comparisons/index.mjs';
import { useState, useEffect } from 'react';
import { installErrorReporting } from '../lib/errorReport';
import { installNavTrail } from '../lib/navBack.mjs';
import Layout from '../components/Layout';
import NewSheet from '../components/NewSheet';
import UpgradeModal from '../components/UpgradeModal';
import AgentCursor from '../components/AgentCursor';
import RecordingsPrompt from '../components/RecordingsPrompt';
import ToastHost from '../components/ToastHost';
import CrisisCard from '../components/CrisisCard';
import { storeGet } from '../lib/browserStore.mjs';
import { scheduleProactiveRefresh, getToken, watchOtherTabs } from '../lib/api';
import { applyTheme, syncThemeFromAccount } from '../lib/theme';
import { useProgress } from '../lib/progress';
import SiteAnalytics from '../components/SiteAnalytics';

export default function App({ Component, pageProps }) {
  const router = useRouter();
  // Public pages render without the signed-in shell. Pricing gets the app nav when signed in.
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => { setSignedIn(Boolean(getToken())); }, [router.pathname]);
  const isLoginPage = ['/', '/login', '/signup', '/pricing', '/auth/callback', '/reset-password', '/instructors', '/copyright', '/mission', '/install-extension', '/privacy', '/terms', '/honor-code', '/connect/claude', '/oauth/consent'].includes(router.pathname)
    && !(router.pathname === '/pricing' && signedIn)
    // Use-case pages (lib/useCases/) and guides (lib/guides/) are public pages.
    || USE_CASES.some(page => useCasePath(page) === router.pathname)
    || COMPARISONS.some(page => comparisonPath(page) === router.pathname)
    || router.pathname === '/guides' || router.pathname === '/guides/[slug]'
    // A shared guide: signed-out visitors get the public frame, students the app.
    || (router.pathname === '/sets/[id]' && !signedIn)
    // A classroom invite: signed-out visitors see who's inviting them, then sign up.
    || (router.pathname === '/join/[token]' && !signedIn)
    // An unknown address, signed out: the public header, not the app's bars (pages/404.js).
    || (router.pathname === '/404' && !signedIn);

  const [usedApp, setUsedApp] = useState(false);
  useEffect(() => { if (!isLoginPage) setUsedApp(true); }, [isLoginPage]);

  // Authentication pages stay light; workspace routes honor the saved preference.
  useEffect(() => { applyTheme(router.pathname); }, [router.pathname]);
  useEffect(() => { installErrorReporting(); }, []);
  // The app's Back buttons step back through this tab's history (lib/navBack.mjs).
  useEffect(() => { installNavTrail(router); }, []);
  // Another tab signed out (or in as someone else): this tab's student data goes too (lib/browserStore.mjs).
  useEffect(() => watchOtherTabs(), []);
  // Tests only (sessionStorage cordiaCursorTest=1, tests/qa/privacy-check.cjs): what the in-memory stores hold now.
  useEffect(() => {
    if (storeGet('session', 'cordiaCursorTest') !== '1') return;
    window.cordiaMemory = async () => {
      const [search, whatsNew, napkin, retain, guideActions] = await Promise.all([
        import('../components/SearchModal'), import('../lib/whatsNew'), import('../components/NapkinVisual'),
        import('../components/RetainCards'), import('../lib/guideActions'),
      ]);
      return {
        search: search.searchCacheSnapshot(), whatsNewUser: whatsNew.whatsNewSnapshot().user,
        napkinUsage: napkin.napkinUsageSnapshot(), lastMiss: retain.lastMissSnapshot(), notice: guideActions.peekNotice(),
      };
    };
    // Fills each store the way the app does (a miss, a carried notice, the visuals left, What's new), to test the resets.
    window.cordiaMemoryFill = async ({ guideId, question }) => {
      const [whatsNew, napkin, retain, guideActions] = await Promise.all([
        import('../lib/whatsNew'), import('../components/NapkinVisual'), import('../components/RetainCards'), import('../lib/guideActions'),
      ]);
      retain.askTutorAboutMiss(guideId, { question, options: ['a', 'b'], correct_index: 0 }, 'b', ['a', 'b']);
      guideActions.carryNotice(`${question} was deleted.`);
      await Promise.all([napkin.loadVisualUsage(), whatsNew.loadWhatsNew()]);
    };
  }, []);
  // Where a signed-out visitor came from (lib/attribution.mjs): fixed labels for their landing on a public page, a
  // shared guide or an invite, kept in this browser and sent once with sign-up. Once per page load, from the real URL.
  useEffect(() => {
    if (getToken() || !landingFor(window.location.pathname)) return;
    try {
      const navigation = performance.getEntriesByType('navigation')[0]?.type;
      recordTouch({ href: window.location.href, referrer: document.referrer, storage: window.localStorage, navigation });
    } catch { /* storage blocked */ }
  }, []);

  // Start proactive token refresh if already logged in; the account's saved theme wins over the cache.
  useEffect(() => {
    if (!getToken()) return;
    scheduleProactiveRefresh();
  }, []);
  // Time zone, Retain misses and the study log: once per load, as soon as someone is signed in.
  useEffect(() => { if (getToken()) { syncServerCopies(); showConnectedAppSets(); } }, [router.pathname]);
  // The account's saved look (light/dark and Make it yours) replaces the local cache as soon as the account loads.
  const progress = useProgress();
  useEffect(() => { syncThemeFromAccount(); }, [progress]);
  const [timerState, setTimerState] = useState({
    mode: 'focus', minutes: 25, seconds: 0, isRunning: false
  });
  // A dynamic route is judged by its real path: a published guide (/guides/<slug>) is a public page,
  // a draft and every app route (/guide/<id>) are not.
  const routePath = router.pathname.includes('[') ? router.asPath.split(/[?#]/)[0] : router.pathname;
  const brandHead = (
    <Head>
      {/* Phones: fit the screen and run edge to edge under the notch. Pinch-zoom stays on (WCAG 1.4.4);
          accidental zoom is prevented by 16px fields and no double-tap zoom (styles/glass.css). */}
      <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" key="viewport" />
      <title>{routeTitle(router.pathname)}</title>
      {/* Signed-in app pages stay out of search (the X-Robots-Tag header says the same). */}
      {isAppRoute(routePath) && <meta name="robots" content={ROBOTS_NOINDEX} key="robots" />}
      <meta name="application-name" content="Cordia Classroom" />
      {/* Signed-in pages share this description; public pages set their own head (components/SeoHead.js). */}
      <meta name="description" content="Turn course material into focused study guides, notes, flashcards, and practice with Cordia Classroom." key="description" />
      <meta property="og:image" content="https://classroom.cordiaai.io/og-image.png" key="og:image" />
      <meta property="og:image:width" content="1200" key="og:image:width" />
      <meta property="og:image:height" content="630" key="og:image:height" />
      <meta name="twitter:card" content="summary_large_image" key="twitter:card" />
    </Head>
  );

  // A printable page is only the paper: no app shell around it.
  if (router.pathname.startsWith('/print/')) {
    return <>{brandHead}<Component {...pageProps} /></>;
  }

  // Outside the shell and keyed, so it stays mounted when a student in the app lands on a public page (Back, or an expired
  // sign-in): a lecture being recorded in it carries on. With nothing recording it closes there (components/NewSheet.js).
  const newSheet = <NewSheet key="new-sheet" inApp={!isLoginPage} />;

  // Keyed like the sheet, so a reply it holds stays when the student lands on a public page.
  const crisisCard = <CrisisCard key="crisis-card" />;

  if (isLoginPage) {
    return <>{brandHead}{crisisCard}<Component {...pageProps} /><ToastHost />{usedApp && newSheet}<SiteAnalytics /></>;
  }

  return (
    <>
      {brandHead}
      {/* A 988 reply whose page the student has left: on top of whatever page they are on, first in the tab order. */}
      {crisisCard}
      <Layout timerState={timerState} setTimerState={setTimerState}>
        <Component {...pageProps} timerState={timerState} setTimerState={setTimerState} />
      </Layout>
      {newSheet}
      <UpgradeModal />
      {/* The app's one toast host: every Undo and message goes through it, and it outlives every page. */}
      <ToastHost />
      {/* Unsent lecture recordings: asked at a sign-out and at the owner's next sign-in (TU4a round 6). */}
      <RecordingsPrompt />
      {/* Cordia's cursor: mounted once at the app root, so it survives route changes (TU4a). */}
      <AgentCursor />
      <SiteAnalytics />
    </>
  );
}

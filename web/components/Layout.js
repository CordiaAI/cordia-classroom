import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Sidebar from './Sidebar';
import LegacySidebar from './LegacySidebar';
import { StudyTabs } from './GuideTabs';
import CursorPrompt from './CursorPrompt';
import GuideJobIndicator from './GuideJobIndicator';
import TipHost from './TipHost';
import Walkthrough from './Walkthrough';
import TimerEngine from './TimerEngine';
import CanvasReminder from './CanvasReminder';
import AiBudgetNotice from './AiBudgetNotice';
import UsernameClaim from './UsernameClaim';
import AgeGate from './AgeGate';
import { useFileDragging } from '../lib/fileDrop';
import { FOCUS_ROUTES } from '../lib/featureReleases';
import { useNewShell } from '../lib/useNewShell';
import { WhatsNewWatcher } from './WhatsNew';
import MakeItYoursHost from './MakeItYours';
import EditSidebarHost from './EditSidebar';

const WIDE = ['/guide/[id]', '/practice', '/practice/[guideId]', '/smartnotes', '/canvas', '/tutor'];
// Study screens run in focus mode: no top bar or tab bar, just the screen's own exit.
const FOCUS = FOCUS_ROUTES;
// Pages that show the Tutor themselves: the full Tutor page and the chat home.
const OWNS_TUTOR = ['/tutor', '/home'];
// The chat home and a chat are one page (pages/home.js, also at /chat/[id]): moving from one to the
// other keeps it mounted, so the home turns into its chat in one move (the page resets itself when
// a different chat opens).
const CHAT_ROUTES = ['/home', '/chat/[id]'];

export default function Layout({ children, timerState, setTimerState }) {
  const router = useRouter();
  const dragging = useFileDragging();
  // The new shell (the sidebar) or today's navigation, by the switch in lib/newShell.mjs
  // and the window's width; null while the page hydrates (lib/useNewShell.js).
  const shell = useNewShell();
  // The Tutor page and the home show the Tutor full size, so Cordia's prompt uses their message box instead of its own.
  // So does a chat, and a class page in the new shell: its own composer talks to the Tutor (components/ClassProject.js).
  const pageOwnsTutor = OWNS_TUTOR.includes(router.pathname) || CHAT_ROUTES.includes(router.pathname)
    || Boolean(shell && router.pathname === '/folder/[id]');
  const activeGuideId = router.query.guideId || (router.pathname === '/guide/[id]' ? router.query.id : '');
  const activeNoteId = router.pathname === '/smartnotes' ? router.query.id : '';
  // Remount the page when the material changes (guide A -> guide B), not on every query tweak.
  // Study screens in the new shell (docs/redesign/PLAN.md T8): the sidebar folds to icons, and the
  // guide's tabs sit across the top with the current tool chosen; the sidebar's toggle brings it back for this visit to the screen. The
  // class is in the server's HTML, so the folded width holds from the first paint (system.css).
  const focus = FOCUS.includes(router.pathname);
  const [sideBack, setSideBack] = useState(false);
  useEffect(() => { setSideBack(false); }, [router.pathname]);
  const studyFold = focus && !sideBack;
  const routeKey = CHAT_ROUTES.includes(router.pathname) ? 'chat' : `${router.pathname}:${router.query.id || ''}:${router.query.guideId || ''}`;

  return (
    <div className={'app-shell' + (focus ? ' is-focus' : '') + (studyFold ? ' is-study-fold' : '') + (router.pathname === '/chat/[id]' ? ' is-chat-route' : '')}>
      {shell ? <Sidebar timerState={timerState} setTimerState={setTimerState} studyFold={studyFold} onStudyFold={focus ? fold => setSideBack(!fold) : null} /> : (
        <div className="c-legacy-nav"><LegacySidebar timerState={timerState} setTimerState={setTimerState} /></div>
      )}
      {shell === null && <>
        <div className="c-glass c-shell-ghost is-side" aria-hidden="true" />
      </>}
      <main id="classroom-main" className="main-content" tabIndex={-1}>
        {shell && focus && <StudyTabs />}
        <div key={routeKey} className={'workspace-route' + (WIDE.includes(router.pathname) && !(router.pathname === '/smartnotes' && !router.query.id) ? ' is-wide' : '')}>
          {children}
        </div>
      </main>
      {dragging && <div className="c-drop-hint" role="status">Drop to upload</div>}
      <GuideJobIndicator />
      <TipHost />
      <WhatsNewWatcher />
      <CanvasReminder />
      <AiBudgetNotice quiet={focus} />
      <UsernameClaim />
      <AgeGate />
      <Walkthrough />
      {/* Make it yours opens from the account menus, Settings and Search, in either shell and at every width. */}
      <MakeItYoursHost />
      <EditSidebarHost />
      <TimerEngine timerState={timerState} setTimerState={setTimerState} />
      {/* Cordia's cursor, a ⌘/ away on every page (components/CursorPrompt.js). */}
      <CursorPrompt owned={pageOwnsTutor} preferredGuideId={activeGuideId} preferredNoteId={activeNoteId} />
    </div>
  );
}

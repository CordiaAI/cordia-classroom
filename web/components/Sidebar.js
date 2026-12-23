import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { BookOpen, Calendar, CalendarCheck, CalendarDays, ChartLine, ChartNoAxesColumn, CircleHelp, Compass, CreditCard, Ellipsis, FilePlus, House, Library, Link2, LogOut, MessageCircle, MessagesSquare, Megaphone, Mic, PanelLeftClose, PanelLeftOpen, Palette, PenLine, Plus, Search, Settings, SquarePen, Stethoscope, User, Users, Zap } from 'lucide-react';
import { apiFetch, cacheUserIdentity, getUserEmail, getUserName } from '../lib/api';
import { signOut as signOutCarefully } from '../lib/signOut';
import FeedbackModal from './FeedbackModal';
import AcademicInfinityMark from './AcademicInfinityMark';
import BrandName from './BrandName';
import SearchModal from './SearchModal';
import HelpSheet from './HelpSheet';
import AccountMenu from './AccountMenu';
import ShortcutsSheet from './ShortcutsSheet';
import TutorBubble from './TutorBubble';
import NotificationBell from './NotificationBell';
import ProgressRing from './ProgressRing';
import ShellMenu from './ShellMenu';
import { COVER_ICON_COMPONENTS } from './CoverArt';
import { ShellTipLayer, useShellTips } from './ShellTips';
import { loadSocialSummary, onSocialSummary } from '../lib/social';
import { openNewSheet } from '../lib/newSheet';
import { classLabel } from '../lib/classLabel';
import { classInitials } from '../lib/classInitials.mjs';
import { initialsFor } from '../lib/avatar.mjs';
import AvatarPhoto from './AvatarPhoto';
import { coverFor } from '../lib/coverDesign.mjs';
import { latestFolders, loadFolders, onFoldersChanged } from '../lib/folders';
import { HELP_EVENT } from '../lib/help';
import { hasOpenDialog } from '../lib/dialogFocus.mjs';
import { openMakeItYours } from '../lib/makeItYours.mjs';
import { tierName } from '../lib/plans';
import { loadClassReadiness } from '../lib/classReadiness';
import { useChats } from '../lib/chats';
import { MAX_LIMIT } from '../lib/chatStore.mjs';
import { moreHref, moreTools, placeCurrent, recentChats, sidebarCurrent, sidebarPlaces } from '../lib/shellTools.mjs';
import { useWhatsNew } from '../lib/whatsNew';
import { walkthroughEvent } from '../lib/walkthrough';
import SidebarChats from './SidebarChats';
import ChatToast from './ChatToast';
import { HOME_ROUTE } from '../lib/newShell.mjs';
import { deviceSet } from '../lib/browserStore.mjs';

// The icons lib/shellTools.mjs names.
const PLACE_ICONS = { BookOpen, Calendar, CalendarCheck, ChartLine, Compass, House, MessageCircle, Mic, PenLine, Stethoscope, Zap };
const DISCOVER = process.env.NEXT_PUBLIC_DISCOVER === '1';

// Phones (under 768px) keep the top bar and tab bar until the phone layout (T9). The top bar's
// links and its account menu cover the places; the tab bar keeps its five.
const navItems = [
  { key: 'dashboard', label: 'Dashboard', href: '/dashboard', icon: House, spot: 'nav-today' },
  { key: 'library', label: 'Library', href: '/library', icon: Library, spot: 'nav-library' },
  { key: 'calendar', label: 'Calendar', href: '/calendar', icon: CalendarDays, spot: 'nav-calendar', tip: 'calendar' },
  { key: 'progress', label: 'Progress', href: '/progress', icon: ChartNoAxesColumn, spot: 'nav-progress' },
];
const assistantItem = { key: 'assistant', label: 'Assistant', href: '/assistant', icon: MessageCircle, spot: 'nav-assistant' };

// The phone tab bar keeps its five: Dashboard, Library, New (between them), Calendar, Assistant.
const tabItems = [
  { label: 'Dashboard', href: '/dashboard', icon: House, spot: 'nav-today' },
  { label: 'Library', href: '/library', icon: Library, spot: 'nav-library' },
  { label: 'Calendar', href: '/calendar', icon: CalendarDays, spot: 'nav-calendar' },
  { label: 'Assistant', href: '/assistant', icon: MessageCircle, spot: 'nav-assistant' },
];

// Every class, by what the sidebar shows (course code, else name), each with its cover colour and what its disc
// carries: its cover icon, or two letters when it has none (lib/classInitials.mjs).
export function sidebarClasses(folders) {
  return (folders || []).map(folder => {
    const { title, code } = classLabel(folder.name);
    const cover = coverFor(folder);
    // icon: the class's own cover icon, the one its page header shows (lib/coverDesign.mjs); the two
    // letters show only when the class has none.
    return { id: folder.id, name: title || 'Class', code: code || title || 'Class', tone: (cover.color % 8) + 1, icon: COVER_ICON_COMPONENTS[cover.icons[0]] ? cover.icons[0] : '', initials: classInitials(code, title || folder.name) || 'CL' };
  }).sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
}

// Guides, notes, lectures, classes and every study screen live inside Library (the phone tab bar).
const LIBRARY_PATHS = ['/library', '/guide', '/flashcards', '/quiz', '/practice', '/nclex', '/learn', '/folder', '/create', '/session', '/class', '/smartnotes', '/lecture'];

export function activeNavHref(pathname) {
  if (pathname === '/dashboard') return '/dashboard';
  if (pathname === '/assistant') return '/assistant';
  if (LIBRARY_PATHS.some(path => pathname === path || pathname.startsWith(path + '/'))) return '/library';
  if (pathname.startsWith('/calendar') || pathname === '/week') return '/calendar';
  if (pathname.startsWith('/canvas')) return '/canvas';
  return '';
}

function isMac() {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');
}

// The sidebar (DESIGN-SPEC 3.2), from 768px up: the mark and "cordia" with the bell and the fold
// toggle; New chat, Make guide and Search; then one scroll with the places (lib/shellTools.mjs SIDEBAR_PLACES and
// More), every class with its icon (and a readiness ring when an exam is coming) and the recent chats; the account
// row. A guide's study tools are not here: they are the tabs on the guide (components/GuideTabs.js), and a class's
// are on its page. Folded, it is 72px of icons, each with a tooltip and a name.
export default function Sidebar({ studyFold = false, onStudyFold = null }) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [plan, setPlan] = useState('');
  const [school, setSchool] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [search, setSearch] = useState(null); // null, or { instant } while Search is open
  // The effect below runs once, so it reads whether Send feedback is open through this.
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [canReviewFeedback, setCanReviewFeedback] = useState(false);
  // Friend and follow requests waiting on you: the badge on Friends in the account menu.
  const [requests, setRequests] = useState(0);
  const countRequests = summary => setRequests((summary?.incoming_friend_requests || 0) + (summary?.incoming_follow_requests || 0));
  useEffect(() => onSocialSummary(countRequests), []);
  useEffect(() => { loadSocialSummary().then(countRequests); }, [router.pathname]);
  const [shortcut, setShortcut] = useState('Ctrl K');
  const avatarRef = useRef(null);
  const sideAvatarRef = useRef(null);
  const chatsRef = useRef(null);
  const [chatsOpen, setChatsOpen] = useState(false);
  const [menuFrom, setMenuFrom] = useState('top'); // which avatar opened the account menu
  const { tip, bind, hide } = useShellTips();

  // Folds to icons, remembered on this device; _document applies it before paint. From 768 to
  // 1099px it is always folded (system.css), so it counts as folded there too.
  const [collapsed, setCollapsed] = useState(false);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    setCollapsed(document.documentElement.dataset.side === 'collapsed');
    const media = window.matchMedia('(max-width: 1099px)');
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  function toggleSide() {
    // A study screen (Learn, Flashcards, Quiz, NCLEX, Practice, Study now) opens folded (components/Layout.js):
    // the toggle brings the sidebar back for this visit, and folds it again, without changing the saved choice
    // (unless the saved choice was folded and the student opens it here).
    if (onStudyFold) {
      hide();
      if (studyFold) {
        onStudyFold(false);
        if (collapsed) {
          setCollapsed(false);
          document.documentElement.dataset.side = 'open';
          try { deviceSet('local', 'cordiaSide', 'open'); } catch { /* storage blocked */ }
        }
      } else onStudyFold(true);
      return;
    }
    const next = !collapsed;
    hide();
    setCollapsed(next);
    document.documentElement.dataset.side = next ? 'collapsed' : 'open';
    try { deviceSet('local', 'cordiaSide', next ? 'collapsed' : 'open'); } catch { /* storage blocked */ }
  }
  const folded = collapsed || narrow || studyFold;
  // Folded by its own toggle or for a study screen: the toggle says Expand.
  const shut = collapsed || studyFold;
  // Folded, every item shows its name as a tooltip; open, the labels already say it.
  const tipFor = key => (folded ? bind(key) : {});
  const active = activeNavHref(router.pathname);

  // Classes come from the shared folders list, and again whenever a class is added, renamed or deleted.
  const [classes, setClasses] = useState(() => (latestFolders() ? sidebarClasses(latestFolders()) : null));
  useEffect(() => {
    let live = true;
    const load = () => loadFolders().then(data => { if (live && Array.isArray(data?.folders)) setClasses(sidebarClasses(data.folders)); });
    load();
    const off = onFoldersChanged(load);
    return () => { live = false; off(); };
  }, []);
  const shownClasses = classes || [];
  const classKey = shownClasses.map(item => item.id).join(',');

  // Readiness rings: Learn's own number for each class's next exam (lib/classReadiness.js). Asked
  // again after Learn, where it changes.
  const [readiness, setReadiness] = useState({});
  useEffect(() => {
    if (!classKey) { setReadiness({}); return undefined; }
    let live = true;
    let last = window.location.pathname;
    const load = fresh => loadClassReadiness(classKey.split(','), { fresh }).then(found => { if (live) setReadiness(found || {}); });
    load(false);
    const onRoute = url => {
      const fresh = last.startsWith('/learn/');
      last = String(url);
      load(fresh);
    };
    router.events.on('routeChangeComplete', onRoute);
    return () => { live = false; router.events.off('routeChangeComplete', onRoute); };
  }, [classKey, router.events]);

  // Recent chats: every chat, newest first, from the saved-chats store the chat page shares
  // (lib/chats.js). Each opens at /chat/<id>; the open one is current.
  const saved = useChats();
  const chats = recentChats(saved.chats, MAX_LIMIT);
  const query = router.query || {};
  const current = sidebarCurrent(router.pathname, query, {
    classIds: shownClasses.map(item => String(item.id)),
    liveChatId: chats.find(chat => chat.live)?.id || '',
  });

  useEffect(() => {
    setShortcut(isMac() ? '⌘K' : 'Ctrl K');
    setEmail(getUserEmail() || '');
    setName(getUserName() || '');
    try { setSchool(localStorage.getItem('cordiaSchool') || ''); } catch { /* storage blocked */ }
    let alive = true;
    apiFetch('/auth/me').then(identity => {
      if (!alive || !identity?.user_id) return;
      cacheUserIdentity(identity);
      setEmail(identity.email || getUserEmail() || '');
      setName(identity.name || getUserName() || '');
    });
    apiFetch('/billing/status').then(status => {
      if (alive && status && !status.detail) setPlan(tierName(status.tier || (status.plan === 'free' ? 'free' : '')));
    });
    apiFetch('/feedback/reviewer-status').then(result => {
      if (alive) setCanReviewFeedback(Boolean(result?.reviewer));
    });
    const onKey = event => {
      // A dialog on the stack is open (the print sheet, the upgrade window, Make it yours, Send feedback, the shortcuts
      // sheet): it has the keyboard, so no shortcut opens another over it.
      if (hasOpenDialog()) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        // From the keyboard: Search shows on the next frame, with no rise (DESIGN-SPEC 6.1). Over Make it yours or
        // Send feedback (a draft and its screenshots) it opens nothing: they are on the stack (the return above).
        setSearch({ instant: true });
      }
      // TEMPORARY (owner request, for testing): Option+F / Alt+F opens Send feedback from anywhere,
      // even while typing. event.code, because Option+F on a Mac types "ƒ". Remove this block later.
      if (event.altKey && !event.metaKey && !event.ctrlKey && event.code === 'KeyF') {
        event.preventDefault();
        setSearch(null);
        setShowFeedback(true);
        return;
      }
      // "?" lists every shortcut, except while typing.
      const typing = event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]');
      if (event.key === '?' && !typing) setShowShortcuts(true);
    };
    // Help opens from anywhere (Learn Cordia's "See all", old Settings links).
    const onHelp = () => setShowHelp(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener(HELP_EVENT, onHelp);
    return () => { alive = false; window.removeEventListener('keydown', onKey); window.removeEventListener(HELP_EVENT, onHelp); };
  }, []);

  // Closing returns focus to the avatar (Escape, choosing an item); an outside click leaves focus where it landed.
  const closeMenu = useCallback(refocus => {
    setMenuOpen(false);
    if (refocus) (menuFrom === 'side' ? sideAvatarRef : avatarRef).current?.focus({ preventScroll: true });
  }, [menuFrom]);
  function toggleMenu(from, event) {
    hide();
    setMenuInstant(event.detail === 0); // From the keyboard it is simply there.
    setMenuFrom(from);
    setMenuOpen(open => !open);
  }
  const [menuInstant, setMenuInstant] = useState(false);
  const moreRef = useRef(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [moreInstant, setMoreInstant] = useState(false);
  const closeMore = useCallback(refocus => {
    setMoreOpen(false);
    if (refocus) moreRef.current?.focus({ preventScroll: true });
  }, []);
  const closeChats = useCallback(refocus => {
    setChatsOpen(false);
    if (refocus) chatsRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const closeAll = () => { setMenuOpen(false); setSearch(null); setChatsOpen(false); setMoreOpen(false); };
    router.events.on('routeChangeStart', closeAll);
    return () => router.events.off('routeChangeStart', closeAll);
  }, [router.events]);

  // The phone top bar's menu has everything; the sidebar's has Settings, Plan, Friends, Help,
  // Send feedback, Make it yours and Sign out (Progress is a place of its own).
  const accountItems = [
    { key: 'progress', label: 'Progress', icon: ChartNoAxesColumn, onSelect: () => router.push('/progress') },
    { key: 'friends', label: 'Friends', icon: Users, badge: requests || null, badgeLabel: `${requests} ${requests === 1 ? 'request' : 'requests'}`, onSelect: () => router.push('/friends') },
    { key: 'profile', label: 'Settings', icon: Settings, onSelect: () => router.push('/settings') },
    { key: 'appearance', label: 'Make it yours', icon: Palette, onSelect: () => openMakeItYours() },
    { key: 'plan', label: 'Plan', icon: CreditCard, onSelect: () => router.push('/settings?section=plan') },
    { key: 'connectors', label: 'Connectors', icon: Link2, onSelect: () => router.push('/settings?section=connectors') },
    { key: 'help', label: 'Help', icon: CircleHelp, onSelect: () => setShowHelp(true) },
    { key: 'feedback', label: 'Send feedback', icon: Megaphone, onSelect: () => setShowFeedback(true) },
    { key: 'signout', label: 'Sign out', icon: LogOut, separated: true, wait: 'wait.signout', onSelect: () => signOut() },
  ];
  // Make it yours holds the light/dark choice now (with the theme, accent, background, font, text size and glass).
  const themeItem = accountItems.find(item => item.key === 'appearance');
  const sideMenuItems = [
    ...['profile', 'plan', 'friends', 'help', 'feedback'].map(key => accountItems.find(item => item.key === key))
      .map(item => (item.key === 'plan' && plan === 'Free' ? { ...item, label: 'Upgrade' } : item)),
    themeItem,
    ...accountItems.filter(item => item.key === 'signout'),
  ];

  // Sends unsent learning events and asks about unsent recordings first (lib/signOut.js), then signs out.
  async function signOut() {
    await signOutCarefully();
    router.push('/');
  }

  // Initials come only from the real name, or from the email's local part ("jane.doe" -> JD).
  const emailName = email ? email.split('@')[0] : '';
  const displayName = name || emailName;
  const initials = initialsFor(name, email);
  const onProfile = ['/settings', '/billing'].includes(router.pathname);
  const planLine = [plan, school].filter(Boolean).join(' · ') || email;

  // New chat opens the chat home; on the home (or the Tutor page) it starts a new chat there.
  function newChat(event) {
    if (router.pathname === HOME_ROUTE || (router.pathname === '/tutor' && !router.query.chat)) {
      event.preventDefault();
      window.dispatchEvent(new Event('cordia:tutor-new'));
    }
  }
  // Make guide opens the New sheet; on the chat home or a class page, files already in the composer go with it
  // (the page takes the event and builds from them through the New sheet).
  function makeGuide() {
    const event = new CustomEvent('cordia:make-guide', { cancelable: true });
    if (window.dispatchEvent(event)) openNewSheet();
  }
  // With many classes the current one can sit outside the scroll: bring it in, moving only as far as it needs. Classes
  // only: a new chat becomes the current row on its first message, and must not scroll the places away.
  const navRef = useRef(null);
  useEffect(() => { navRef.current?.querySelector("[aria-current='page'][data-agent-target^='sidebar.class:']")?.scrollIntoView({ block: 'nearest' }); }, [current, classKey, folded]);
  const whatsNew = useWhatsNew();
  const places = sidebarPlaces({ discover: DISCOVER });
  const moreItems = moreTools({ nursing: Boolean(whatsNew.user?.nursing) }).map(item => {
    const href = moreHref(item.key, router.pathname, query);
    return {
      key: item.key, label: item.label, meta: item.meta, icon: PLACE_ICONS[item.icon], target: 'sidebar.' + item.key, href,
      onSelect: item.key === 'record' ? () => { walkthroughEvent('record-opened'); openNewSheet('record'); } : undefined,
      current: placeCurrent(router.pathname) === 'more' && href === router.pathname,
    };
  });
  const sideTips = [
    { key: 'home', title: 'Home' },
    { key: 'toggle', title: shut ? 'Expand sidebar' : 'Collapse sidebar' },
    { key: 'bell', title: 'Notifications' },
    { key: 'new', title: 'New chat' },
    { key: 'make', title: 'Make guide' },
    { key: 'search', title: `Search (${shortcut})` },
    ...places.map(place => ({ key: 'place:' + place.key, title: place.label })),
    { key: 'more', title: 'More' },
    { key: 'add', title: 'Add a class' },
    // A class: its name, then its code and readiness on the line under it.
    ...shownClasses.map(item => ({
      key: 'class:' + item.id, title: item.name,
      line: [item.code !== item.name && item.code, readiness[item.id] && `${readiness[item.id].percent}% ready`].filter(Boolean).join(' · '),
    })),
    { key: 'chats', title: 'Recent chats' },
    { key: 'account', title: displayName || 'Account' },
  ];

  return (
    <>
      <a className="workspace-skip-link" href="#classroom-main">Skip to content</a>
      <aside className={'c-side' + (shut ? ' is-collapsed' : '')} aria-label="Sidebar">
        <div className="c-side-head">
          <Link className="c-side-brand" href={HOME_ROUTE} aria-label="Cordia Classroom, home" {...tipFor('home')}>
            <AcademicInfinityMark className="top-navigation-mark" title="" />
            <span className="c-side-label"><BrandName /></span>
          </Link>
          <span className="c-side-head-tools">
            <NotificationBell variant="side" buttonProps={bind('bell')} />
            <button type="button" className="c-side-icon c-side-toggle" onClick={toggleSide} aria-label={shut ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!shut} data-agent-target="sidebar.toggle" {...bind('toggle')}>
              {shut ? <PanelLeftOpen size={20} strokeWidth={1.75} aria-hidden="true" /> : <PanelLeftClose size={20} strokeWidth={1.75} aria-hidden="true" />}
            </button>
          </span>
        </div>

        <div className="c-side-top">
          <Link href={HOME_ROUTE} className="c-btn c-btn--primary c-side-new" aria-label="New chat" aria-current={current === 'new' ? 'page' : undefined} onClick={newChat} {...tipFor('new')}>
            <SquarePen size={20} strokeWidth={1.75} aria-hidden="true" /><span className="c-side-label">New chat</span>
          </Link>
          <button type="button" className="c-side-item c-side-link" data-spot="new" data-agent-target="sidebar.make" onClick={makeGuide} aria-label="Make guide" {...tipFor('make')}>
            <FilePlus size={20} strokeWidth={1.75} aria-hidden="true" /><span className="c-side-label">Make guide</span>
          </button>
          <button type="button" className="c-side-item c-side-search" onClick={() => setSearch({ instant: false })} data-search-button aria-label={`Search (${shortcut})`} aria-keyshortcuts={shortcut === '⌘K' ? 'Meta+K' : 'Control+K'} {...tipFor('search')}>
            <Search size={20} strokeWidth={1.75} aria-hidden="true" /><span className="c-side-label">Search</span><kbd className="c-side-kbd" aria-hidden="true">{shortcut}</kbd>
          </button>
        </div>

        <nav ref={navRef} className="c-side-nav" aria-label="Places, classes and chats" onScroll={hide}>
          <ul className="c-side-list c-side-places">
            {places.map(place => {
              const Icon = PLACE_ICONS[place.icon];
              return (
                <li key={place.key}>
                  <Link className="c-side-item c-side-link" href={place.href} aria-label={place.label} aria-current={current === 'place:' + place.key ? 'page' : undefined}
                    data-agent-target={'sidebar.' + place.key} data-tip={place.key === 'calendar' ? 'calendar' : undefined} {...tipFor('place:' + place.key)}>
                    <Icon size={20} strokeWidth={1.75} aria-hidden="true" /><span className="c-side-label">{place.label}</span>
                  </Link>
                </li>
              );
            })}
            <li>
              <button ref={moreRef} type="button" className="c-side-item c-side-link" aria-label="More" aria-haspopup="menu" aria-expanded={moreOpen} aria-current={current === 'place:more' ? 'page' : undefined}
                data-agent-target="sidebar.more" {...tipFor('more')} onClick={event => { hide(); setMoreInstant(event.detail === 0); setMoreOpen(open => !open); }}>
                <Ellipsis size={20} strokeWidth={1.75} aria-hidden="true" /><span className="c-side-label">More</span>
              </button>
            </li>
          </ul>

          <div className="c-side-section" role="group" aria-labelledby="c-side-classes">
            <div className="c-side-heading-row">
              <h2 id="c-side-classes" className="c-side-heading">Classes</h2>
            </div>
            {shownClasses.length > 0 && (
              <ul className="c-side-list">
                {shownClasses.map(item => {
                  const ready = readiness[item.id];
                  const ClassIcon = COVER_ICON_COMPONENTS[item.icon];
                  return (
                    <li key={item.id}>
                      <Link className="c-side-item c-side-class" href={`/folder/${item.id}`} data-agent-target={'sidebar.class:' + item.id} aria-current={current === 'class:' + item.id ? 'page' : undefined}
                        aria-label={[item.code === item.name ? item.name : `${item.code}, ${item.name}`, ready && `${ready.percent}% ready for the next exam`].filter(Boolean).join(', ')}
                        {...tipFor('class:' + item.id)}>
                        <span className="c-side-dot" style={{ '--dot': `var(--cover-ink-${item.tone})`, '--dot-wash': `var(--cover-${item.tone})` }} aria-hidden="true">
                          <span className="c-side-initials">{ClassIcon ? <ClassIcon size={20} strokeWidth={1.75} aria-hidden="true" /> : item.initials}</span>
                        </span>
                        <span className="c-side-label">{item.code}</span>
                        {ready && (
                          <span className="c-side-ready" aria-hidden="true">
                            <span className="c-side-label">{ready.percent}%</span>
                            <ProgressRing value={ready.percent / 100} size={16} stroke={2.25} label={false} title={`${ready.percent}% ready for the next exam`} />
                          </span>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
            {classes && classes.length === 0 && <Link className="c-side-item c-side-link" href="/library?add=class" aria-label="Add a class" {...tipFor('add')}><Plus size={20} strokeWidth={1.75} aria-hidden="true" /><span className="c-side-label">Add a class</span></Link>}
          </div>

          <SidebarChats chats={chats} current={current} editable={saved.editable} classes={classes || []} failed={saved.failed} loaded={saved.loaded} more={saved.more} limited={saved.limited} />
          {/* Folded, the chats open from one icon, in a menu beside the sidebar. */}
          <button ref={chatsRef} type="button" className="c-side-item c-side-chats-icon" aria-label="Recent chats" aria-haspopup="menu" aria-expanded={chatsOpen}
            aria-current={folded && current.startsWith('chat:') ? 'page' : undefined} {...tipFor('chats')} onClick={() => { hide(); setChatsOpen(open => !open); }}>
            <MessagesSquare size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </nav>

        <div className="c-side-foot">
          <button ref={sideAvatarRef} type="button" className="c-side-item c-side-account" onClick={event => toggleMenu('side', event)} aria-expanded={menuOpen && menuFrom === 'side'} aria-haspopup="menu"
            aria-current={current === 'account' ? 'page' : undefined} aria-label={`${displayName || 'Account'}, account menu`} {...tipFor('account')}>
            <span className="c-avatar c-side-avatar" aria-hidden="true"><AvatarPhoto>{initials || <User size={18} strokeWidth={1.75} />}</AvatarPhoto></span>
            <span className="c-side-label c-side-who"><strong className="c-truncate">{displayName || 'Account'}</strong>{planLine && <span className="c-truncate">{planLine}</span>}</span>
            <Ellipsis className="c-side-dots" size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </aside>
      <ShellTipLayer tip={menuOpen || chatsOpen || moreOpen ? null : tip} items={sideTips} />
      <ShellMenu open={chatsOpen && folded} onClose={closeChats} anchorRef={chatsRef} side="right" label="Recent chats"
        items={chats.slice(0, 12).map(chat => ({ key: chat.key, label: chat.title, href: chat.href, current: current === chat.key }))} />
      <ShellMenu open={moreOpen} onClose={closeMore} anchorRef={moreRef} side="right" label="More" items={moreItems} instant={moreInstant} />
      <ChatToast />


      {/* Phones: brand, search and account on top; the tab bar below. */}
      <header className="c-topbar">
        <Link className="c-brand" href="/dashboard" aria-label="Cordia Classroom, Dashboard">
          <AcademicInfinityMark className="top-navigation-mark" title="" />
          <span><BrandName /></span>
        </Link>

        <nav className="c-nav" aria-label="Primary">
          {[...navItems, assistantItem].map(item => (
            <Link key={item.href} href={item.href} aria-current={active === item.href ? 'page' : undefined} data-spot={item.spot}>
              <item.icon size={20} strokeWidth={1.75} aria-hidden="true" />
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="c-bar-actions">
          {/* Search is an icon: the ⌘K / Ctrl K shortcut shows on hover. */}
          <button type="button" className="c-btn c-btn--secondary c-searchbtn" onClick={() => setSearch({ instant: false })} data-search-button aria-label={`Search (${shortcut})`} title={`Search (${shortcut})`} aria-keyshortcuts={shortcut === '⌘K' ? 'Meta+K' : 'Control+K'}>
            <Search size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <NotificationBell variant="top" />
          <button type="button" className="c-btn c-btn--primary c-new-btn" data-spot="new" onClick={() => openNewSheet()}>
            <Plus size={20} strokeWidth={1.75} aria-hidden="true" />New
          </button>
          <div className="c-menu-wrap">
            <button ref={avatarRef} type="button" className={'c-avatar' + (onProfile ? ' is-active' : '')} onClick={event => toggleMenu('top', event)} aria-expanded={menuOpen && menuFrom === 'top'} aria-haspopup="menu" aria-label={initials ? `${initials} account menu` : 'Account menu'}>
              <AvatarPhoto>{initials || <User size={20} strokeWidth={1.75} aria-hidden="true" />}</AvatarPhoto>
            </button>
            <AccountMenu open={menuOpen} onClose={closeMenu} anchorRef={menuFrom === 'side' ? sideAvatarRef : avatarRef} placement={menuFrom === 'side' ? 'above' : 'below'} instant={menuInstant}
              items={menuFrom === 'side' ? sideMenuItems : accountItems} />
          </div>
        </div>
      </header>

      <nav className="c-tabbar" aria-label="Primary">
        {tabItems.slice(0, 2).map(item => (
          <Link key={item.href} href={item.href} aria-current={active === item.href ? 'page' : undefined} data-spot={item.spot}>
            <item.icon size={20} strokeWidth={1.75} aria-hidden="true" />
            {item.label}
          </Link>
        ))}
        <button type="button" className="c-tab-new" data-spot="new" onClick={() => openNewSheet()} aria-label="New">
          <span className="c-tab-new-dot"><Plus size={22} strokeWidth={2} aria-hidden="true" /></span>
          New
        </button>
        {tabItems.slice(2).map(item => (
          <Link key={item.href} href={item.href} aria-current={active === item.href ? 'page' : undefined} data-spot={item.spot}>
            <item.icon size={20} strokeWidth={1.75} aria-hidden="true" />
            {item.label}
          </Link>
        ))}
      </nav>
      <TutorBubble />

      {search && <SearchModal instant={search.instant} onClose={() => setSearch(null)} />}
      {showHelp && (
        <HelpSheet
          onClose={() => setShowHelp(false)}
          onFeedback={() => { setShowHelp(false); setShowFeedback(true); }}
          onShortcuts={() => { setShowHelp(false); setShowShortcuts(true); }}
          canReviewFeedback={canReviewFeedback}
        />
      )}
      {showFeedback && <FeedbackModal onClose={() => setShowFeedback(false)} />}
      {showShortcuts && <ShortcutsSheet onClose={() => setShowShortcuts(false)} />}
    </>
  );
}

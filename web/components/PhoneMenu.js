import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { ChevronDown, Ellipsis, Menu as MenuIcon, MessageCircle, Plus, SlidersHorizontal, X } from 'lucide-react';
import AcademicInfinityMark from './AcademicInfinityMark';
import AccountMenu from './AccountMenu';
import BodyPortal from './BodyPortal';
import BrandName from './BrandName';
import { COVER_ICON_COMPONENTS } from './CoverArt';
import { NAV_ICONS } from './navIcons';
import PhoneSky from './PhoneSky';
import SidebarChats from './SidebarChats';
import { sidebarClasses } from './Sidebar';
import { crisisTutorHref, keepsCrisisReply, useChats } from '../lib/chats';
import { MAX_LIMIT } from '../lib/chatStore.mjs';
import { loadClassReadiness } from '../lib/classReadiness';
import { latestFolders, loadFolders, onFoldersChanged } from '../lib/folders';
import { NAV_ITEMS, navLayout, openEditSidebar } from '../lib/navItems.mjs';
import { HOME_ROUTE } from '../lib/newShell.mjs';
import { openNewSheet } from '../lib/newSheet';
import { closePhoneMenu, openPhoneMenu, phoneMenuOpen, watchPhoneMenu } from '../lib/phoneMenu.mjs';
import { moreHref, placeCurrent, recentChats, sidebarCurrent } from '../lib/shellTools.mjs';
import { useProgress } from '../lib/progress';
import { CRISIS_LINE } from '../lib/tutorCrisis.mjs';
import useDialogFocus from '../lib/useDialogFocus';
import { walkthroughEvent } from '../lib/walkthrough';
import { useWhatsNew } from '../lib/whatsNew';

const DISCOVER = process.env.NEXT_PUBLIC_DISCOVER === '1';
const EXIT_MS = 200; // tokens.css --dur-exit

// The closed Tutor drawer stays mounted, inert, with the last messages in it.
const shownNodes = selector => [...document.querySelectorAll(selector)].filter(node => !node.closest('[inert]'));
const onScreen = selector => shownNodes(selector).length > 0;

// A crisis reply that is not saved: kept in this tab, or shown for a message that never went out.
const UNSAVED_REPLY = '.cordia-tutor-message:is(.is-crisis, [data-unsaved])';
// With nothing to reach, the error line under the message says where to call instead (lib/useTutorChat.js screenUnsent).
const ERROR_LINE = ':is(.cordia-tutor-message.error, .composer-note.is-error)';
const unsavedReply = () => shownNodes(UNSAVED_REPLY).at(-1) || shownNodes(ERROR_LINE).find(node => node.textContent.includes(CRISIS_LINE));
// Scrolled into view, wherever the student is: in a chat to its first line, as when it arrives, and on the home, where it
// stands on the page itself, to the middle. A moment later, because the thread scrolls to its end when Past chats closes
// over it. Smooth like that scroll (lib/useTutorChat.js), also with reduced motion: a jump loses to one still running.
function scrollToReply() {
  setTimeout(() => {
    const reply = unsavedReply();
    const thread = reply?.closest('.cordia-tutor-messages');
    if (!thread) { reply?.scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }
    const top = thread.scrollTop + reply.getBoundingClientRect().top - thread.getBoundingClientRect().top - 24;
    thread.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }, 60);
}

const useOpen = () => useSyncExternalStore(watchPhoneMenu, phoneMenuOpen, () => false);

// The button that opens the menu: in the phone top bar, and in a chat's own header (a chat hides the top bar).
export function PhoneMenuButton({ className = '' }) {
  const open = useOpen();
  return (
    <button type="button" className={'c-icon-btn phone-menu-btn ' + className} aria-label="Menu" aria-haspopup="dialog" aria-expanded={open}
      data-agent-target="phone.menu" onClick={openPhoneMenu}>
      <MenuIcon size={20} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

// Phones' navigation with the new shell's switch on: what the student keeps in the sidebar (lib/navItems.mjs) as tiles, the rest under More, then every
// class, the recent chats and the account row, in a pane that slides in from the left. It reads its lists only once it
// is open. account: { items, name, detail, avatar } from the top bar (components/LegacySidebar.js).
export default function PhoneMenu({ account }) {
  const open = useOpen();
  const router = useRouter();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (open) { setShown(true); return undefined; }
    const timer = setTimeout(() => setShown(false), EXIT_MS);
    return () => clearTimeout(timer);
  }, [open]);
  useEffect(() => {
    router.events.on('routeChangeStart', closePhoneMenu);
    // Turned or widened past a phone, the sidebar takes over.
    const wide = window.matchMedia('(min-width: 768px)');
    wide.addEventListener('change', closePhoneMenu);
    return () => { closePhoneMenu(); router.events.off('routeChangeStart', closePhoneMenu); wide.removeEventListener('change', closePhoneMenu); };
  }, [router.events]);
  if (!open && !shown) return null;
  return <BodyPortal><Pane open={open} account={account} /></BodyPortal>;
}

function Pane({ open, account }) {
  const router = useRouter();
  const paneRef = useRef(null);
  const accountRef = useRef(null);
  const [accountOpen, setAccountOpen] = useState(false);
  const closeAccount = useCallback(refocus => {
    setAccountOpen(false);
    if (refocus) accountRef.current?.focus({ preventScroll: true });
  }, []);
  // Escape closes the account menu first, then this. A chat's title being edited, and its options, take their own.
  useDialogFocus(paneRef, () => (accountOpen ? closeAccount(true) : closePhoneMenu()), open, { ownEscape: '.c-side-chat-rename, [role="menu"]:not(.acct-menu)' });

  const [classes, setClasses] = useState(() => (latestFolders() ? sidebarClasses(latestFolders()) : null));
  useEffect(() => {
    let live = true;
    const load = () => loadFolders().then(data => { if (live && Array.isArray(data?.folders)) setClasses(sidebarClasses(data.folders)); });
    load();
    const off = onFoldersChanged(load);
    return () => { live = false; off(); };
  }, []);
  const classKey = (classes || []).map(item => item.id).join(',');
  const [readiness, setReadiness] = useState({});
  useEffect(() => {
    if (!classKey) return undefined;
    let live = true;
    loadClassReadiness(classKey.split(','), { fresh: false }).then(found => { if (live) setReadiness(found || {}); });
    return () => { live = false; };
  }, [classKey]);

  const saved = useChats();
  const chats = recentChats(saved.chats, MAX_LIMIT);
  const query = router.query || {};
  // The same saved choice as the sidebar's (Edit sidebar…), so a phone and a computer show the same places.
  const whatsNew = useWhatsNew();
  const nav = navLayout(useProgress().nav, { discover: DISCOVER, nursing: Boolean(whatsNew.user?.nursing), phone: true });
  const current = sidebarCurrent(router.pathname, query, {
    shown: nav.shown.map(item => item.key),
    classIds: (classes || []).map(item => String(item.id)), liveChatId: chats.find(chat => chat.live)?.id || '',
  });
  const [moreOpen, setMoreOpen] = useState(false);
  // The page that is open but not on a tile: More is lit, and its name says which one.
  const openPlace = placeCurrent(router.pathname);
  const openInMore = current === 'place:more' ? NAV_ITEMS.find(item => item.key === openPlace)?.label || '' : '';
  // An item on a tile, or as a row under More with what it is for. One with no address opens the New sheet instead.
  const navItem = (item, className) => {
    const tile = className === 'phone-menu-place';
    const Icon = NAV_ICONS[item.icon];
    const href = moreHref(item.key, router.pathname, query);
    const shared = { className, 'data-agent-target': 'menu.' + item.key };
    const body = <><Icon size={tile ? 22 : 20} strokeWidth={1.75} aria-hidden="true" />{tile ? item.label : <span className="phone-menu-text"><span>{item.label}</span><span className="phone-menu-meta">{item.meta}</span></span>}</>;
    if (href) return <Link {...shared} href={href} aria-current={openPlace === item.key ? 'page' : undefined}>{body}</Link>;
    return <button {...shared} type="button" onClick={() => { closePhoneMenu(); walkthroughEvent('record-opened'); openNewSheet('record'); }}>{body}</button>;
  };

  // A link to the page already open changes no route, so the menu closes itself.
  const onClick = event => { if (event.target.closest('a')) closePhoneMenu(); };
  // The home, and the Tutor page, start a new chat in place. A crisis reply that could not be saved is never dropped
  // that way: where it is on screen it stays, and anywhere else this opens it, as the Tutor button does.
  async function askTutor(event) {
    const onTutor = router.pathname === '/tutor' && !router.query.chat;
    const onHome = router.pathname === HOME_ROUTE;
    // Past chats covers the conversation, and any reply in it: back to the conversation first (components/AIChatWidget.js).
    if (router.pathname === '/tutor' && onScreen('.tutor-chats')) {
      event.preventDefault();
      window.dispatchEvent(new Event('cordia:tutor-show-chat'));
      scrollToReply();
      return;
    }
    // Not saved, and in the open conversation: it stays, whatever chat or page this is, and scrolls into view.
    if (unsavedReply()) { event.preventDefault(); scrollToReply(); return; }
    // On the Tutor page the kept reply may belong to an older chat: a chat that doesn't show it makes way for a new one.
    // With no message on screen (an error line is none) the chat is still loading, or is new already.
    const loading = onTutor && !onScreen('.cordia-tutor-message:not(.error)');
    if (keepsCrisisReply() && (!onTutor || loading)) {
      event.preventDefault();
      if (loading) return;
      const href = await crisisTutorHref();
      if (unsavedReply()) { scrollToReply(); return; } // one came up meanwhile
      if (href || !onHome) { router.push(href || HOME_ROUTE); return; }
    } else if (!onHome && !onTutor) return;
    event.preventDefault();
    window.dispatchEvent(new Event('cordia:tutor-new'));
  }

  return (
    <div className={'phone-menu-layer' + (open ? '' : ' is-leaving')} onClick={event => { if (event.target === event.currentTarget) closePhoneMenu(); }}>
      <div ref={paneRef} className="c-sheet phone-menu" role="dialog" aria-modal="true" aria-label="Menu" tabIndex={-1} inert={open ? undefined : true} onClick={onClick}>
        <PhoneSky />
        <div className="phone-menu-head">
          <Link className="c-brand" href={HOME_ROUTE} aria-label="Cordia Classroom, home">
            <AcademicInfinityMark className="top-navigation-mark" title="" /><span><BrandName /></span>
          </Link>
          <button type="button" className="c-icon-btn" aria-label="Close menu" onClick={closePhoneMenu}><X size={20} strokeWidth={1.75} aria-hidden="true" /></button>
        </div>
        <div className="phone-menu-scroll">
          <Link href={HOME_ROUTE} className="c-btn c-btn--primary phone-menu-new" aria-current={current === 'new' ? 'page' : undefined} onClick={askTutor}>
            <MessageCircle size={20} strokeWidth={1.75} aria-hidden="true" />Ask the Tutor
          </Link>
          <nav aria-label="Places">
            <ul className="phone-menu-places">
              {nav.shown.map(item => <li key={item.key}>{navItem(item, 'phone-menu-place')}</li>)}
              <li>
                <button type="button" className="phone-menu-place" aria-expanded={moreOpen} aria-controls="phone-menu-more"
                  aria-label={openInMore ? `More, ${openInMore} is open` : undefined} aria-current={openInMore ? 'page' : undefined} data-agent-target="menu.more" onClick={() => setMoreOpen(value => !value)}>
                  {moreOpen ? <ChevronDown size={22} strokeWidth={1.75} aria-hidden="true" /> : <Ellipsis size={22} strokeWidth={1.75} aria-hidden="true" />}More
                </button>
              </li>
            </ul>
            {moreOpen && (
              <ul id="phone-menu-more" className="c-side-list phone-menu-more">
                {nav.more.map(item => <li key={item.key}>{navItem(item, 'c-side-item')}</li>)}
                <li>
                  <button type="button" className="c-side-item" data-agent-target="menu.edit" onClick={() => { closePhoneMenu(); openEditSidebar(); }}>
                    <SlidersHorizontal size={20} strokeWidth={1.75} aria-hidden="true" />
                    <span className="phone-menu-text"><span>Edit sidebar…</span><span className="phone-menu-meta">Choose what shows, and in what order</span></span>
                  </button>
                </li>
              </ul>
            )}
          </nav>

          <div className="c-side-section" role="group" aria-labelledby="phone-menu-classes">
            <div className="c-side-heading-row">
              <h2 id="phone-menu-classes" className="c-side-heading">Classes</h2>
              <Link className="c-icon-btn" href="/library?add=class" aria-label="Add a class"><Plus size={20} strokeWidth={1.75} aria-hidden="true" /></Link>
            </div>
            <ul className="c-side-list">
              {(classes || []).map(item => {
                const ready = readiness[item.id];
                const ClassIcon = COVER_ICON_COMPONENTS[item.icon];
                return (
                  <li key={item.id}>
                    <Link className="c-side-item" href={`/folder/${item.id}`} data-agent-target={'menu.class:' + item.id} aria-current={current === 'class:' + item.id ? 'page' : undefined}
                      aria-label={[item.code === item.name ? item.name : `${item.code}, ${item.name}`, ready && `${ready.percent}% ready for the next exam`].filter(Boolean).join(', ')}>
                      <span className="c-side-dot" style={{ '--dot': `var(--cover-ink-${item.tone})`, '--dot-wash': `var(--cover-${item.tone})` }} aria-hidden="true">
                        <span className="c-side-initials">{ClassIcon ? <ClassIcon size={18} strokeWidth={1.75} aria-hidden="true" /> : item.initials}</span>
                      </span>
                      <span className="c-side-label">{item.code}</span>
                      {ready && <span className="c-side-ready" aria-hidden="true">{ready.percent}%</span>}
                    </Link>
                  </li>
                );
              })}
              {classes && classes.length === 0 && <li><Link className="c-side-item" href="/library?add=class"><Plus size={20} strokeWidth={1.75} aria-hidden="true" /><span className="c-side-label">Add a class</span></Link></li>}
            </ul>
          </div>

          <SidebarChats chats={chats} current={current} editable={saved.editable} classes={classes || []} failed={saved.failed} loaded={saved.loaded} more={saved.more} limited={saved.limited} />
        </div>
        <div className="phone-menu-foot">
          <button ref={accountRef} type="button" className="c-side-item c-side-account" aria-haspopup="menu" aria-expanded={accountOpen} aria-current={current === 'account' ? 'page' : undefined}
            aria-label={`${account.name || 'Account'}, account menu`} onClick={() => setAccountOpen(value => !value)}>
            <span className="c-avatar c-side-avatar" aria-hidden="true">{account.avatar}</span>
            <span className="c-side-who"><strong className="c-truncate">{account.name || 'Account'}</strong>{account.detail && <span className="c-truncate">{account.detail}</span>}</span>
            {account.badge ? <span className="phone-menu-badge" aria-hidden="true">{account.badge}</span> : null}
            <Ellipsis className="c-side-dots" size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <AccountMenu open={open && accountOpen} onClose={closeAccount} anchorRef={accountRef} placement="above"
            items={account.items.map(item => ({ ...item, onSelect: () => { closePhoneMenu(); item.onSelect(); } }))} />
        </div>
      </div>
    </div>
  );
}

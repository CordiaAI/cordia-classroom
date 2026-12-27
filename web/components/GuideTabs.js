import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { GraduationCap, Layers, ListChecks, NotebookText, PencilLine, Stethoscope } from 'lucide-react';
import SegmentedControl from './SegmentedControl';
import PhoneSky from './PhoneSky';
import CordiaLoader from './CordiaLoader';
import { useGuideInfo } from '../lib/guideInfo';
import { loadStudyGuide } from '../lib/studyGuide';
import { useWhatsNew } from '../lib/whatsNew';
import { guideTabCurrent, guideTabHref, guideTabs, pageGuideId } from '../lib/shellTools.mjs';

const ICONS = { GraduationCap, Layers, ListChecks, NotebookText, PencilLine, Stethoscope };

// The tools of one guide, across the top of the guide and of every screen that studies it: Guide, Learn,
// Flashcards, Quiz, Practice and, for nursing material, NCLEX. In the new shell only: across the top of a wide window,
// and on a phone (dock) a bar of icons at the bottom, beside the Tutor's button (styles/phone.css).
// tabs: [{ key, label, icon, href, count, spot, onOpen, build: { busy, disabled, title, run } }]. `build` is a tab
// whose cards have to be made first: a button that makes them and then opens it (pages/guide/[id].js).
export default function GuideTabs({ tabs, current, dock = false }) {
  const bar = useRef(null);
  // Six tabs or large text can be wider than a small phone: the bar scrolls, starting with the current tab in view.
  useEffect(() => {
    const here = dock && bar.current?.querySelector('.is-active');
    if (here) bar.current.scrollLeft = here.offsetLeft - (bar.current.clientWidth - here.offsetWidth) / 2;
  }, [dock, current, tabs.length]);
  const strip = (
    <nav className={dock ? 'guide-dock c-glass' : 'guide-strip'} aria-label="Study this guide">
      <SegmentedControl kind="group" label="Study this guide" innerRef={bar}>
        {tabs.map(tab => {
          const Icon = ICONS[tab.icon];
          const target = 'guide.tab.' + tab.key;
          const count = tab.count !== undefined && <span className="guide-strip-count">{tab.count}</span>;
          const label = <><Icon size={18} strokeWidth={1.75} aria-hidden="true" />{dock ? <span className="guide-dock-label">{tab.short || tab.label}{count && <> {count}</>}</span> : <>{tab.label}{count}</>}</>;
          if (tab.build) {
            return (
              <button key={tab.key} type="button" data-spot={tab.spot} data-agent-target={target} data-agent-builds="" disabled={tab.build.disabled} aria-busy={tab.build.busy} title={tab.build.title} onClick={tab.build.run}>
                {tab.build.busy ? <><CordiaLoader size={18} label="" />{dock ? <span className="guide-dock-label">Making…</span> : 'Making cards…'}</> : label}
              </button>
            );
          }
          const here = tab.key === current;
          return (
            <Link key={tab.key} href={tab.href} className={here ? 'is-active' : undefined} aria-current={here ? 'page' : undefined} data-spot={tab.spot} data-agent-target={target} onClick={tab.onOpen}>{label}</Link>
          );
        })}
      </SegmentedControl>
    </nav>
  );
  // On the page itself, not inside its content: a page's entrance moves its wrapper, and a fixed bar would move with it.
  return dock ? createPortal(<><div className="guide-dock-fade" aria-hidden="true"><PhoneSky /></div>{strip}</>, document.body) : strip;
}

// The tabs on a study screen (components/Layout.js). The guide page draws its own, which can also make the cards.
export function StudyTabs({ dock = false }) {
  const router = useRouter();
  const guideId = pageGuideId(router.pathname, router.query);
  const current = guideTabCurrent(router.pathname, router.query);
  const info = useGuideInfo(guideId);
  const { user } = useWhatsNew();
  // Flashcards reads only the cards, which don't say whether the guide is nursing material: read the guide once, so
  // the NCLEX tab is the same on every screen of it. Until then the student's own subject decides.
  const unread = Boolean(info && !info.viewer && info.nursing === undefined);
  useEffect(() => { if (unread) loadStudyGuide(guideId).catch(() => {}); }, [unread, guideId]);
  if (!guideId || !current || current === 'outline') return null;
  // Someone else's shared guide has its own page and no drawing board or NCLEX of yours.
  const shared = Boolean(info?.viewer);
  const tabs = guideTabs({ nursing: current === 'nclex' || Boolean(info?.nursing ?? user?.nursing) })
    .filter(tab => !shared || tab.key === current || !['practice', 'nclex'].includes(tab.key))
    .map(tab => ({ ...tab, href: shared && tab.key === 'outline' ? '/sets/' + encodeURIComponent(guideId) : guideTabHref(tab.key, guideId) }));
  return <GuideTabs tabs={tabs} current={current} dock={dock} />;
}

import { useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { GraduationCap, Layers, ListChecks, NotebookText, PencilLine, Stethoscope } from 'lucide-react';
import SegmentedControl from './SegmentedControl';
import CordiaLoader from './CordiaLoader';
import { useGuideInfo } from '../lib/guideInfo';
import { loadStudyGuide } from '../lib/studyGuide';
import { useWhatsNew } from '../lib/whatsNew';
import { guideTabCurrent, guideTabHref, guideTabs, pageGuideId } from '../lib/shellTools.mjs';

const ICONS = { GraduationCap, Layers, ListChecks, NotebookText, PencilLine, Stethoscope };

// The tools of one guide, across the top of the guide and of every screen that studies it: Guide, Learn,
// Flashcards, Quiz, Practice and, for nursing material, NCLEX. Wide windows in the new shell only.
// tabs: [{ key, label, icon, href, count, spot, onOpen, build: { busy, disabled, title, run } }]. `build` is a tab
// whose cards have to be made first: a button that makes them and then opens it (pages/guide/[id].js).
export default function GuideTabs({ tabs, current }) {
  return (
    <nav className="guide-strip" aria-label="Study this guide">
      <SegmentedControl kind="group" label="Study this guide">
        {tabs.map(tab => {
          const Icon = ICONS[tab.icon];
          const target = 'guide.tab.' + tab.key;
          const label = <><Icon size={18} strokeWidth={1.75} aria-hidden="true" />{tab.label}{tab.count !== undefined && <span className="guide-strip-count">{tab.count}</span>}</>;
          if (tab.build) {
            return (
              <button key={tab.key} type="button" data-spot={tab.spot} data-agent-target={target} data-agent-builds="" disabled={tab.build.disabled} aria-busy={tab.build.busy} title={tab.build.title} onClick={tab.build.run}>
                {tab.build.busy ? <><CordiaLoader size={18} label="" />Making cards…</> : label}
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
}

// The strip on a study screen (components/Layout.js). The guide page draws its own, which can also make the cards.
export function StudyTabs() {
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
  return <GuideTabs tabs={tabs} current={current} />;
}

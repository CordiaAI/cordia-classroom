import Link from 'next/link';
import { CalendarCheck, GraduationCap, Layers, ListChecks, NotebookText, PencilLine } from 'lucide-react';
import { PANE_TOOLS, cardTitle, paneHref, paneKey } from '../lib/toolPane.mjs';

const ICONS = { GraduationCap, Layers, ListChecks, PencilLine, NotebookText, CalendarCheck };

// The counts on a tool card, where the guide list the Tutor already has knows them: a practice set is
// always 10 problems, and Flashcards has the guide's card count. Learn and Quiz count ideas from the guide's
// text, which the list doesn't carry, so their cards show no count rather than a guess.
function cardCounts(pane, guide) {
  if (pane.tool === 'practice') return '10 problems';
  const cards = Number(guide?.flashcard_count) || 0;
  if (pane.tool === 'flashcards' && cards) return `${cards} ${cards === 1 ? 'card' : 'cards'}`;
  return '';
}

// A Tutor reply's tool card: "<Tool> · <set>" and its counts, a link to the tool's own full page. Nothing
// opens beside or over the chat. It is the student's own control: it carries no data-agent-target, so
// Cordia's cursor can never click it.
export default function ToolCard({ pane, guide }) {
  const Icon = ICONS[PANE_TOOLS[pane.tool]?.icon] || NotebookText;
  const counts = cardCounts(pane, guide);
  return (
    <Link href={paneHref(pane)} className="tool-card" data-tool-card={paneKey(pane)}>
      <span className="tool-card-tile"><Icon size={20} strokeWidth={1.75} aria-hidden="true" /></span>
      <span className="tool-card-text">
        <span className="tool-card-title c-truncate">{cardTitle(pane, guide)}</span>
        {counts && <span className="tool-card-meta">{counts}</span>}
      </span>
    </Link>
  );
}

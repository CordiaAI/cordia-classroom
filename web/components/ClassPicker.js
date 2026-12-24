import { Check, ChevronDown, FileText } from 'lucide-react';
import Menu from './Menu';

// One class or "All classes", for the chat home's top bar and the composer (DESIGN-SPEC 4.1, 4.2):
// the class's colour dot, its code and a chevron, opening a small glass menu.
// It is the app's one dropdown (.c-picker, .c-picker-list: the same look as the Tutor's picker, components/TutorSelect.js).
// classes: [{ id, code, name, tone }] (components/Sidebar.js sidebarClasses); value: an id or ''.
// guide: a guide the chat is about ({ id, title }), shown as the picker's value in place of a class until a class
// or All classes is picked (lib/chatScope.mjs); onChange then clears it.
// locked (CLASS-SCOPE, a class page): the chat stays in that class, so the picker offers no other class and no
// All classes. With no guide to drop it is a plain label, not a menu; with one, its menu holds the guide and the class.
// A class's colour dot as a menu icon. "All classes" keeps the dot's slot, so every label starts on one line, but draws nothing.
export const classDot = tone => function ClassDot() {
  return <span className={'c-class-dot' + (tone ? '' : ' is-none')} style={tone ? { '--dot': `var(--cover-ink-${tone})` } : undefined} aria-hidden="true" />;
};

// The picker's choices, for its own menu and for the docked composer's + menu (components/Composer.js), which shows
// them one level down. label: what the picker reads now.
export function classMenuItems({ classes = [], value = '', onChange, guide = null, locked = false }) {
  const own = locked ? classes.filter(item => String(item.id) === String(value)) : classes;
  const picked = guide ? null : own.find(item => String(item.id) === String(value)) || null;
  return [
    ...(guide ? [{ key: 'guide', label: guide.title || 'This guide', icon: FileText, current: true, onSelect: () => {} }] : []),
    ...(locked ? [] : [{ key: 'all', label: 'All classes', icon: classDot(0), current: !picked && !guide, onSelect: () => onChange('') }]),
    ...own.map(item => ({ key: String(item.id), label: item.code, meta: item.name !== item.code ? item.name : undefined, icon: classDot(item.tone), current: picked?.id === item.id, onSelect: () => onChange(String(item.id)) })),
  ];
}

export default function ClassPicker({ classes = [], value = '', onChange, size = 'md', guide = null, locked = false }) {
  const own = locked ? classes.filter(item => String(item.id) === String(value)) : classes;
  const picked = guide ? null : own.find(item => String(item.id) === String(value)) || null;
  const guideLabel = guide ? guide.title || 'This guide' : '';
  if (locked && !guide) {
    const label = picked ? picked.code : 'All classes';
    return (
      <span className={`c-class-picker is-${size} is-locked`} title={picked ? `This chat stays in ${picked.name || picked.code}` : undefined}>
        <span className="sr-only">Class: </span>
        {picked && <span className="c-class-dot" style={{ '--dot': `var(--cover-ink-${picked.tone})` }} aria-hidden="true" />}
        <span className="c-class-picker-label">{label}</span>
      </span>
    );
  }
  const items = classMenuItems({ classes, value, onChange, guide, locked });
  return (
    <Menu
      label={guide ? `Scope: ${guideLabel}` : `Class: ${picked ? picked.code : 'All classes'}`}
      align="left"
      items={items}
      triggerClassName={`c-class-picker c-picker is-${size}`}
      menuClassName="c-picker-list"
      currentMark={<Check className="c-picker-check" size={16} strokeWidth={1.75} aria-hidden="true" />}
      trigger={<>
        {guide && <FileText size={16} strokeWidth={1.75} aria-hidden="true" />}
        {picked && <span className="c-class-dot" style={{ '--dot': `var(--cover-ink-${picked.tone})` }} aria-hidden="true" />}
        <span className="c-class-picker-label">{guide ? guideLabel : picked ? picked.code : 'All classes'}</span>
        <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
      </>}
    />
  );
}

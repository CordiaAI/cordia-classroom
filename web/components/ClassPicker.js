import { ChevronDown, FileText } from 'lucide-react';
import Menu from './Menu';

// One class or "All classes", for the chat home's top bar and the composer (DESIGN-SPEC 4.1, 4.2):
// a quiet button with the class's colour dot, its code and a chevron, opening a small glass menu.
// classes: [{ id, code, name, tone }] (components/Sidebar.js sidebarClasses); value: an id or ''.
// guide: a guide the chat is about ({ id, title }), shown as the picker's value in place of a class until a class
// or All classes is picked (lib/chatScope.mjs); onChange then clears it.
// locked (CLASS-SCOPE, a class page): the chat stays in that class, so the picker offers no other class and no
// All classes. With no guide to drop it is a plain label, not a menu; with one, its menu holds the guide and the class.
export default function ClassPicker({ classes = [], value = '', onChange, size = 'md', guide = null, locked = false }) {
  const own = locked ? classes.filter(item => String(item.id) === String(value)) : classes;
  const picked = guide ? null : own.find(item => String(item.id) === String(value)) || null;
  const guideLabel = guide ? guide.title || 'This guide' : '';
  const dot = tone => function ClassDot() {
    // "All classes" keeps the dot's slot, so every label starts on one line, but draws nothing.
    return <span className={'c-class-dot' + (tone ? '' : ' is-none')} style={tone ? { '--dot': `var(--cover-ink-${tone})` } : undefined} aria-hidden="true" />;
  };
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
  const items = [
    ...(guide ? [{ key: 'guide', label: guideLabel, icon: FileText, current: true, onSelect: () => {} }] : []),
    ...(locked ? [] : [{ key: 'all', label: 'All classes', icon: dot(0), current: !picked && !guide, onSelect: () => onChange('') }]),
    ...own.map(item => ({ key: String(item.id), label: item.code, meta: item.name !== item.code ? item.name : undefined, icon: dot(item.tone), current: picked?.id === item.id, onSelect: () => onChange(String(item.id)) })),
  ];
  return (
    <Menu
      label={guide ? `Scope: ${guideLabel}` : `Class: ${picked ? picked.code : 'All classes'}`}
      align="left"
      items={items}
      triggerClassName={`c-class-picker is-${size}`}
      trigger={<>
        {guide && <FileText size={16} strokeWidth={1.75} aria-hidden="true" />}
        {picked && <span className="c-class-dot" style={{ '--dot': `var(--cover-ink-${picked.tone})` }} aria-hidden="true" />}
        <span className="c-class-picker-label">{guide ? guideLabel : picked ? picked.code : 'All classes'}</span>
        <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
      </>}
    />
  );
}

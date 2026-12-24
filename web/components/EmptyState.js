import Link from 'next/link';

// The one empty state: an icon, a one-line title, one line of help and one button, centred (.c-empty in
// styles/system.css). `card` puts it on a glass card; `compact` is the short form for a list inside a tab that
// holds several. `action` is { label, icon?, href | onClick, primary?, ...button attributes }; a page whose empty
// state already offers two ways in passes them as children instead.
export default function EmptyState({ icon: Icon, title, help, action, card = false, compact = false, alert = false, children }) {
  return (
    <div className={'c-empty' + (card ? ' c-card' : '') + (compact ? ' c-empty--compact' : '')} role={alert ? 'alert' : undefined}>
      {Icon && <Icon size={32} strokeWidth={1.75} aria-hidden="true" />}
      <p className="c-section-title">{title}</p>
      {help && <p className="c-meta">{help}</p>}
      {action && <EmptyAction {...action} />}
      {children}
    </div>
  );
}

function EmptyAction({ label, icon: Icon, href, primary = false, ...rest }) {
  const className = 'c-btn ' + (primary ? 'c-btn--primary' : 'c-btn--secondary');
  const face = <>{Icon && <Icon size={20} strokeWidth={1.75} aria-hidden="true" />}{label}</>;
  return href
    ? <Link href={href} className={className} {...rest}>{face}</Link>
    : <button type="button" className={className} {...rest}>{face}</button>;
}

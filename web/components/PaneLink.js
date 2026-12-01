import Link from 'next/link';
import { useToolPane } from '../lib/toolPaneContext';

// A link from one study tool to another (Learn's Quiz, Match and Final check). On its own page it is a plain
// link; in the chat's tool pane a plain click opens that tool in the pane, on the same guide, so the student
// stays beside the chat (lib/toolPaneContext.js). A modified click still opens the page in a new tab.
export default function PaneLink({ href, tool, query = {}, onClick, children, ...rest }) {
  const pane = useToolPane();
  function open(event) {
    onClick?.(event);
    if (!pane || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    pane.open({ tool, query });
  }
  return <Link href={href} onClick={open} {...rest}>{children}</Link>;
}

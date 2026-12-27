import { useIsoLayoutEffect } from './useMover';
import { landClass, leaveClass } from './classcard.mjs';

// A class page's part in a class card opening into it and closing again (classcard.mjs): it says when the page is drawn
// and when it goes. page: a ref to the element that holds the parts marked data-open.
export default function useClassOpen(id, drawn, page) {
  useIsoLayoutEffect(() => {
    if (!drawn) return undefined;
    const node = page.current;
    landClass(id, node);
    return () => leaveClass(id, node);
  }, [id, drawn]);
}

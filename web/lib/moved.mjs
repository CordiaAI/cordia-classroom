// Where two pages that are gone live now. Old addresses (/week, /canvas) still arrive from saved links and from the
// backend's replies: pages/week.js and pages/canvas.js send them on, and the cursor reads the Tutor's links through movedHref.
export const WEEK_HREF = '/dashboard?plan=week';
export const CANVAS_HREF = '/settings?section=connectors&open=canvas';

export function movedHref(href) {
  const path = String(href || '').split(/[?#]/)[0];
  return path === '/week' ? WEEK_HREF : path === '/canvas' ? CANVAS_HREF : href;
}

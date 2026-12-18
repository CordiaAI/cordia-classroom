import { useEffect, useState } from 'react';
import { cssVar } from '../../lib/cssVar';
import { LIGHT_PALETTE, REAL_COLORS } from '../../lib/visualPalette.mjs';

export function currentTheme() {
  return typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

// The colors a visual spec names (c1-c6, ink, muted, paper, hairline), read from the --draw-* tokens
// so a visual matches the page in glass light and Lamplit charcoal dark, plus the fixed real-object
// colors (black, white, grey, metal, brown, gold) that never change with the theme.
export function visualPalette() {
  const read = (name, key) => cssVar(name, LIGHT_PALETTE[key]);
  return {
    c1: read('--draw-blue', 'c1'), c2: read('--draw-orange', 'c2'), c3: read('--draw-teal', 'c3'),
    c4: read('--draw-purple', 'c4'), c5: read('--draw-olive', 'c5'), c6: read('--draw-red', 'c6'),
    ink: read('--draw-ink', 'ink'), muted: read('--draw-graphite', 'muted'), paper: read('--draw-paper', 'paper'),
    hairline: read('--draw-hairline', 'hairline'),
    ...Object.fromEntries(Object.entries(REAL_COLORS).map(([key, value]) => [key, cssVar(`--real-${key}`, value)])),
  };
}

// The page theme, kept current when the student switches it.
export function useTheme() {
  const [theme, setTheme] = useState('light');
  useEffect(() => {
    setTheme(currentTheme());
    const observer = new MutationObserver(() => setTheme(currentTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent', 'data-look'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

export function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

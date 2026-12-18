// Light-theme colors for visual specs: a copy of the light --draw-* tokens of styles/tokens.css, for
// SVG files the server stores (shown through <img>, where tokens don't reach). The one sanctioned copy:
// tests/color-tokens.test.mjs checks every value still matches tokens.css.
export const LIGHT_PALETTE = {
  c1: '#2F5FA8', c2: '#A2570E', c3: '#1F7A70', c4: '#6B4BA8', c5: '#536149', c6: '#B42318',
  ink: '#2B2A33', muted: '#6E7378', paper: '#FBFCFB', hairline: 'rgba(23, 27, 24, 0.16)',
};
// Real-object colors (--real-* in tokens.css): the same in light and dark, for things whose color is a fact.
export const REAL_COLORS = {
  black: '#1F1F22', white: '#EEEDE8', grey: '#8A8D91', metal: '#B3B8BE', brown: '#7A5433', gold: '#C9A13B',
};

// Contrast in the folded column (feedback V4), measured over the real rendered background: the sidebar pixel
// beside the buttons (light and dark; top, middle and bottom of the column, where the sky shows through most).
//   BASE=http://localhost:3122 node tests/qa/folded-sidebar-contrast.cjs
// Icons, the current class's ring and the focus ring need 3:1; the class initials on their wash 4.5:1.
const { chromium } = require(require('path').join(__dirname, '../../node_modules/playwright'));
const { install, createState, TOKEN, USER } = require('./mock-api.cjs');
const BASE = process.env.BASE || 'http://localhost:3122';
const lum = ([r, g, b]) => { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const parse = s => { const m = s.match(/[\d.]+/g).map(Number); return [m[0], m[1], m[2], m[3] ?? 1]; };
const over = (fg, bg) => fg.slice(0, 3).map((c, i) => c * fg[3] + bg[i] * (1 - fg[3]));
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  for (const theme of ['light', 'dark']) {
    const c = await b.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
    const st = createState(true); await install(c, st); const p = await c.newPage();
    await p.goto(BASE + '/login');
    await p.evaluate(([t, u, th]) => { localStorage.setItem('authToken', t); localStorage.setItem('userId', u); localStorage.setItem('refreshToken', 'r'); localStorage.setItem('cordiaSide', 'collapsed'); localStorage.setItem('theme', th); }, [TOKEN, USER, theme]);
    await p.goto(BASE + '/folder/f0000000-0000-4000-8000-000000000001'); await p.waitForTimeout(5000);
    await p.addStyleTag({ content: 'nextjs-portal{display:none!important}' }); await p.mouse.move(700, 450); await p.waitForTimeout(400);
    const info = await p.evaluate(() => {
      const css = (el, prop) => getComputedStyle(el)[prop];
      const side = document.querySelector('.c-side').getBoundingClientRect();
      const icon = document.querySelector('.c-side [data-nav-item="search"] svg');
      const chats = document.querySelector('.c-side .c-side-chats-icon').getBoundingClientRect();
      const dot = document.querySelector('.c-side .c-side-class[aria-current="page"] .c-side-dot');
      const r = dot.getBoundingClientRect();
      return { icon: css(icon, 'color'), ink: css(dot, 'color'), wash: css(dot, 'backgroundColor'), ring: css(dot, 'boxShadow'), focus: getComputedStyle(document.documentElement).getPropertyValue('--focus-ring'),
        probes: [[side.left + 4, side.top + 230], [side.left + 4, chats.top + 22], [side.left + 4, side.bottom - 120]], ringAt: [r.right + 1, r.top + r.height / 2] };
    });
    const shot = await p.screenshot();
    const px = await p.evaluate(async ([src, pts]) => { const im = new Image(); im.src = src; await im.decode(); const cv = document.createElement('canvas'); cv.width = im.width; cv.height = im.height; const g = cv.getContext('2d'); g.drawImage(im, 0, 0); return pts.map(([x, y]) => [...g.getImageData(Math.round(x), Math.round(y), 1, 1).data].slice(0, 3)); }, ['data:image/png;base64,' + shot.toString('base64'), [...info.probes]]);
    const ringColor = parse(info.ring.match(/(rgba?\([^)]*\))[^,]*0px 0px 0px 2px/)[1]);
    const focus = parse(info.focus.trim().startsWith('#') ? 'rgb(' + info.focus.trim().slice(1).match(/../g).map(h => parseInt(h, 16)).join(',') + ')' : info.focus);
    const out = px.map(bg => ({ bg: bg.join(','), icon: ratio(over(parse(info.icon), bg), bg).toFixed(2), currentRing: ratio(over(ringColor, bg), bg).toFixed(2), focusRing: ratio(over(focus, bg), bg).toFixed(2) }));
    const wash = parse(info.wash);
    const low = out.flatMap(o => [o.icon, o.currentRing, o.focusRing]).map(Number).filter(v => v < 3);
    if (low.length || ratio(parse(info.ink), wash.slice(0, 3)) < 4.5) process.exitCode = 1;
    console.log(theme, JSON.stringify(out), 'initials on wash', ratio(parse(info.ink), wash.slice(0, 3)).toFixed(2), 'current ring vs wash', ratio(ringColor, wash.slice(0, 3)).toFixed(2));
    await c.close();
  }
  await b.close();
})();

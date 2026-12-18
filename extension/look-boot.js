// Runs in the side panel's <head> before first paint, so the student's look is on <html> before anything is drawn
// and the panel never flashes another look. It reads the panel's own copy of the look (extension localStorage
// "cordiaPanelLook", written by panel-look.js in the shape of the website's themeSettings.bootCache) and does no
// maths. With no copy yet the panel is Cordia's default look and follows the device for light or dark.
(function () {
  try {
    var d = document.documentElement;
    var c = null;
    try { c = JSON.parse(localStorage.getItem('cordiaPanelLook') || 'null'); } catch (e) { c = null; }
    if (!c || typeof c !== 'object') c = null;
    var ap = c && c.ap;
    if (ap !== 'light' && ap !== 'dark') ap = 'system';
    var dark = ap === 'dark' || (ap === 'system' && !!window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
    d.setAttribute('data-theme', dark ? 'dark' : 'light');
    if (!c) return;
    var a = c.a || {};
    for (var k in a) { if (/^data-[a-z]+$/.test(k) && typeof a[k] === 'string' && /^[a-z0-9-]+$/.test(a[k])) d.setAttribute(k, a[k]); }
    // The website's first-paint checks, a little stricter: a custom accent's and the glass level's variables only as numbers, the
    // photo's signed link only as url("https://...") with nothing that could end the value early, its place, zoom
    // and dims only as plain numbers.
    var v = c.v || {};
    for (var n in v) {
      var x = v[n];
      if (typeof x === 'string' && ((/^--(ca-[a-z-]+|glass-level)$/.test(n) && /^[0-9., ]+$/.test(x))
        || (n === '--wall-url' && /^url\("https:\/\/[^\s"'()\\]+"\)$/.test(x))
        || (/^--wall-(pos|zoom|dim-light|dim-dark)$/.test(n) && /^[0-9.% ]+$/.test(x))
        || (n === '--wall-filter' && /^(none|blur\([0-9.]+px\))$/.test(x)))) d.style.setProperty(n, x);
    }
  } catch (e) { /* the default look stays */ }
})();

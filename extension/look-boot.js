// Runs in the side panel's <head> before first paint, so the student's look is on <html> before anything is drawn
// and the panel never flashes another look. The panel keeps its copy of the look in the extension's storage
// (chrome.storage.local "panelLook", written by panel-look.js in the shape of the website's themeSettings.bootCache,
// with `u`, the account it belongs to). That copy can hold a private photo's link, so it is drawn only for the
// account signed in now: the panel stays hidden (for the few milliseconds the read takes) until the copy is checked
// against the sign-in token's account. No token, or another account's copy: the copy is removed and the default
// look shows. Every sign-out removes it as well (asai-bridge.js, background.js).
(function () {
  var d = document.documentElement;
  var deviceDark = function () { return !!window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches; };
  d.setAttribute('data-theme', deviceDark() ? 'dark' : 'light');
  // The account a sign-in token belongs to (its `sub`), or ''. panel-look.js uses the same reading.
  function tokenUser(token) {
    try {
      var part = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      var sub = JSON.parse(atob(part + '===='.slice(0, (4 - (part.length % 4)) % 4))).sub;
      return typeof sub === 'string' ? sub : '';
    } catch (e) { return ''; }
  }
  window.cordiaTokenUser = tokenUser;
  function show() { d.removeAttribute('data-look-wait'); }
  function apply(c) {
    var ap = c.ap;
    if (ap !== 'light' && ap !== 'dark') ap = 'system';
    d.setAttribute('data-theme', ap === 'dark' || (ap === 'system' && deviceDark()) ? 'dark' : 'light');
    var a = c.a || {};
    for (var k in a) { if (/^data-[a-z]+$/.test(k) && typeof a[k] === 'string' && /^[a-z0-9-]+$/.test(a[k])) d.setAttribute(k, a[k]); }
    // The website's first-paint checks, a little stricter: a custom accent's and the glass level's variables only as
    // numbers, the photo's signed link only as url("https://...") with nothing that could end the value early, its
    // place, zoom and dims only as plain numbers.
    var v = c.v || {};
    for (var n in v) {
      var x = v[n];
      if (typeof x === 'string' && ((/^--(ca-[a-z-]+|glass-level)$/.test(n) && /^[0-9., ]+$/.test(x))
        || (n === '--wall-url' && /^url\("https:\/\/[^\s"'()\\]+"\)$/.test(x))
        || (/^--wall-(pos|zoom|dim-light|dim-dark)$/.test(n) && /^[0-9.% ]+$/.test(x))
        || (n === '--wall-filter' && /^(none|blur\([0-9.]+px\))$/.test(x)))) d.style.setProperty(n, x);
    }
  }
  // The panel's old copy (before it moved to chrome.storage) could hold a photo link: never kept.
  try { localStorage.removeItem('cordiaPanelLook'); } catch (e) { /* nothing to remove */ }
  try {
    d.setAttribute('data-look-wait', '');
    setTimeout(show, 400); // never left hidden: if storage doesn't answer, the default look shows
    chrome.storage.local.get(['authToken', 'panelLook'], function (r) {
      try {
        var c = r && r.panelLook;
        var user = r && r.authToken ? tokenUser(r.authToken) : '';
        if (c && typeof c === 'object' && user && c.u === user) apply(c);
        else if (c) chrome.storage.local.remove('panelLook');
      } catch (e) { /* the default look stays */ }
      show();
    });
  } catch (e) { show(); }
})();

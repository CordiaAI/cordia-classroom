// The script pages/_document.js runs before first paint, so the saved look is on <html> before
// anything is drawn and no page flashes the default. It reads the device cache lib/theme.js keeps
// (localStorage "cordiaLook", written by themeSettings.bootCache) and does no maths: a custom
// accent's variables are already in the cache. It is a string so a test can run it.
//
// The cache is one small value per account, under "cordiaLook:<user id>" (the id is in the key, never in the
// value), so a shared browser holds each account's look apart and the next account to sign in can only find its
// own. A cache written before that (one shared "cordiaLook") is read once for the account that has none yet,
// unless it names another account; lib/theme.js moves it to the account's own key and removes it.
//
// Public pages stay the Cordia default in light whatever was saved: LIGHT_ONLY and LIGHT_SIGNED_OUT below decide
// it, here and in lib/theme.js alike. Pricing is light and default for everyone, signed in or not.
import { USE_CASES, useCasePath } from './useCases/index.mjs';
import { COMPARISONS, comparisonPath } from './comparisons/index.mjs';

export const LOOK_KEY = 'cordiaLook';
// Public pages that still use the student's own text size (it is for reading, not looks): the Cordia default in
// light in every other way.
export const KEEPS_SIZE = ['/pricing'];
// The device cache of one account ('' when nobody is signed in).
export const lookKeyFor = id => (id ? LOOK_KEY + ':' + id : '');

// Pages that are always the Cordia default in light, signed in or not, and the path prefixes that are (a printed
// page is paper white). The first-paint script and lib/theme.js isLightOnly read only these, so they cannot disagree.
export const LIGHT_ONLY = ['/', '/login', '/signup', '/pricing', '/reset-password'];
export const LIGHT_ONLY_PREFIXES = ['/print/'];
export const lightAlways = path => LIGHT_ONLY.includes(path) || LIGHT_ONLY_PREFIXES.some(prefix => path.startsWith(prefix));
// Public reading pages that are the Cordia default in light for a signed-out visitor and follow the account's look
// when signed in, plus every guide under /guides/ (GUIDES_PREFIX, which also covers the /guides/[slug] route pattern
// lib/theme.js is given), and /404 (the unknown-address page: its address says nothing about who is looking, so a
// signed-out visitor gets no sky and a signed-in student gets their look). The one list both the first-paint script and lib/theme.js read, so a page can never get
// the student's look (or the sky) from one and the default from the other.
export const LIGHT_SIGNED_OUT = ['/privacy', '/terms', '/honor-code', '/mission', '/instructors', '/copyright', '/connect/claude', '/guides', '/404', ...USE_CASES.map(useCasePath), ...COMPARISONS.map(comparisonPath)];
export const GUIDES_PREFIX = '/guides/';
export const lightWhenSignedOut = path => LIGHT_SIGNED_OUT.includes(path) || path.startsWith(GUIDES_PREFIX);
// Does this page draw the Cordia default in light, with no sky? `signedIn` is whether an account's token is on this device.
export const isLightPath = (path, signedIn) => lightAlways(path) || (lightWhenSignedOut(path) && !signedIn);

export function bootScript(lightSignedOut = LIGHT_SIGNED_OUT) {
  return '(function(){try{'
    + 'var d=document.documentElement,ls=localStorage,p=location.pathname;'
    + 'var light=' + JSON.stringify(LIGHT_ONLY) + '.indexOf(p)>-1||' + JSON.stringify(LIGHT_ONLY_PREFIXES) + ".some(function(x){return p.indexOf(x)===0})||((" + JSON.stringify(lightSignedOut) + ".indexOf(p)>-1||p.indexOf('" + GUIDES_PREFIX + "')===0)&&!ls.getItem('authToken'));"
    + "var me=ls.getItem('userId')||'',c=null,other=false;"
    // Another account's look on this browser: its own key, or the shared cache from before the keys when that names
    // another account. It is never painted, and it makes the old light/dark key (shared too) untrusted, so the next
    // account sees the Cordia default in Light, not the previous account's look. lib/theme.js applies the same rule.
    + "if(me){var raw=ls.getItem('" + LOOK_KEY + ":'+me),old=raw===null;if(old)raw=ls.getItem('" + LOOK_KEY + "');"
    + "try{c=JSON.parse(raw||'null')}catch(e){}"
    + "if(old&&c&&typeof c.u==='string'&&c.u&&c.u!==me){c=null;other=true}"
    + "for(var j=0;j<ls.length;j++){var k=ls.key(j);if(k&&k.indexOf('" + LOOK_KEY + ":')===0&&k!=='" + LOOK_KEY + ":'+me){other=true;break}}}"
    // Appearance: the saved look, else the old light/dark choice, else Light. An account that is new (lib/theme.js)
    // gets Match device written into the cache as soon as the account is known, so only then does this follow
    // the device: with no cache and no account yet, an existing student never flashes dark.
    + "var ap=c&&c.ap;if(ap!=='light'&&ap!=='dark'&&ap!=='system'){var t=other?null:ls.getItem('theme');ap=t==='dark'||t==='light'?t:'light'}"
    // The time-of-day sky (lib/skyTime.mjs, the same hours as skyPeriod): only off a public page, only when the saved
    // settings allow it (read from the settings themselves, the same rule as skyAllowed, so a cache written before
    // V3b let every background take the tint still paints it; with no cache it is the default, on), and not when the
    // device asks for less transparency or cannot frost. Set here, before first paint, so the right sky is the first
    // one drawn; at night it turns a Match device page dark. Never without an account (no authToken): an address the script cannot place (an unknown URL, a page that sends a visitor to sign in)
    // shows a signed-out visitor no sky.
    + "var sky=null,s=c&&c.s||{};"
    + "var sk=c?((s.look||'none')==='none'&&s.glass!=='solid'&&s.skyTime!==false):true;"
    + "if(!light&&sk&&ls.getItem('authToken')){var rt=!!window.matchMedia&&matchMedia('(prefers-reduced-transparency: reduce)').matches;"
    + "var fr=!window.CSS||!CSS.supports||CSS.supports('backdrop-filter','blur(1px)')||CSS.supports('-webkit-backdrop-filter','blur(1px)');"
    + "if(!rt&&fr){var h=new Date().getHours();sky=h>=20||h<6?'night':h>=17?'evening':h>=11?'day':'morning';d.setAttribute('data-sky',sky)}}"
    + "var dark=!light&&(ap==='dark'||(ap==='system'&&(sky==='night'||!!window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches)));"
    + "d.setAttribute('data-theme',dark?'dark':'light');"
    // A public page that keeps the student's text size.
    + "if(light&&c&&" + JSON.stringify(KEEPS_SIZE) + ".indexOf(p)>-1&&c.a&&/^[a-z]+$/.test(c.a['data-size']||''))d.setAttribute('data-size',c.a['data-size']);"
    + 'if(!light&&c){'
    + "var a=c.a||{};for(var k in a){if(/^data-[a-z]+$/.test(k)&&typeof a[k]==='string')d.setAttribute(k,a[k])}"
    // "Your own" background (lib/wallpaper.mjs): its signed link only as url("https://...") with nothing that could
    // end the value early; its place and dims only as plain numbers.
    + "var v=c.v||{};for(var n in v){var x=v[n];if(typeof x==='string'&&(/^--(ca-[a-z-]+|glass-level)$/.test(n)||(n==='--wall-url'&&/^url\\(\"https:\\/\\/[^\\s\"'()\\\\]+\"\\)$/.test(x))||(/^--wall-(pos|dim-light|dim-dark)$/.test(n)&&/^[0-9.% ]+$/.test(x))))d.style.setProperty(n,x)}"
    + "var f=c.f||[];for(var i=0;i<f.length;i++){if(typeof f[i]==='string'&&f[i].indexOf('/fonts/')===0){var l=document.createElement('link');l.rel='preload';l.as='font';l.type='font/woff2';l.crossOrigin='anonymous';l.href=f[i];document.head.appendChild(l)}}"
    + '}'
    + "d.setAttribute('data-side',ls.getItem('cordiaSide')==='collapsed'?'collapsed':'open');"
    + '}catch(e){}})();';
}

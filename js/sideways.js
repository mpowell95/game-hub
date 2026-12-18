// js/sideways.js - phones are portrait only (2026-11-12, Matt: "no game in the entire game hub needs landscape mode...
// Let's just turn it off"). A classic script, loaded right after no-zoom.js on the hub and the profile page.
//
// It reads how the PHONE is held (screen.orientation, else window.orientation), never the page's shape: an on-screen
// keyboard or Android split screen makes an upright phone's page short and wide, and a CSS orientation query then
// covered the name gate while the player typed (2026-11-12 review). A PHONE = a touch screen whose short side is under
// 500 px (tablets and desktops never qualify). When it is sideways, <html> gets `gh-sideways` (css/hub.css shows the
// "Turn your phone upright" cover) and `gamehub:sideways` fires with detail true/false (js/hub.js pauses the game).
// It also stamps the Spanish `lang` early, so the cover is in the right language before js/i18n.js loads.
(function () {
  var root = document.documentElement;
  try { if (localStorage.getItem('gamehub.lang.v1') === 'es') root.lang = 'es'; } catch (e) { /* storage off */ }
  function isPhone() {
    var s = window.screen || {};
    var short = Math.min(s.width || 0, s.height || 0);
    var coarse = false;
    try { coarse = window.matchMedia('(pointer: coarse)').matches; } catch (e) { /* old browser */ }
    return coarse && short > 0 && short < 500;
  }
  function isSideways() {
    try {
      var o = window.screen && window.screen.orientation && window.screen.orientation.type;
      if (typeof o === 'string' && o) return o.indexOf('landscape') === 0;
    } catch (e) { /* not supported */ }
    if (typeof window.orientation === 'number') return Math.abs(window.orientation) === 90;
    return false;   // unknown: never cover
  }
  var last = null;
  function update() {
    var on = isPhone() && isSideways();
    if (on === last) return;
    last = on;
    if (on) root.classList.add('gh-sideways'); else root.classList.remove('gh-sideways');
    try { window.dispatchEvent(new CustomEvent('gamehub:sideways', { detail: on })); } catch (e) { /* old browser */ }
  }

  // THE iPAD LAYOUT (2026-12-18, Matt: "Build iPad layout" on docs/mockups/ipad/). A TABLET = a touch screen whose
  // short side is 700 px or more (iPad mini 744). Upright, the page is laid out as tall as Matt's phone (874 CSS px)
  // and zoomed to fill the screen (the viewport meta, as js/desk-preview.js does): every game about 1.35x bigger on an
  // iPad Air, no game's code changed. Sideways the page keeps its own viewport. <html> gets `gh-tablet` (+ `gh-tablet-up`
  // or `gh-tablet-side`; css/hub.css: the Games tab 4 / 6 across). RELEASED to everyone the same day (Matt: "Release it");
  // `?ipad=off` / `?ipad=on` turns it off or back on for ONE browser (gamehub.tabletView.v1, a preference, never synced).
  var TKEY = 'gamehub.tabletView.v1';
  var PHONE_H = 874;
  var meta = document.querySelector('meta[name="viewport"]');
  var origMeta = meta ? (meta.getAttribute('content') || '') : '';
  try {
    var q = /[?&]ipad=(on|off)\b/.exec(location.search || '');
    if (q) { if (q[1] === 'on') localStorage.setItem(TKEY, '1'); else localStorage.setItem(TKEY, '0'); }
  } catch (e) { /* storage off */ }
  function tabletWanted() {
    try {
      var v = localStorage.getItem(TKEY);
      if (v === '1') return true;
      if (v === '0') return false;
      return true;   // RELEASED to everyone 2026-12-18 (Matt: "Release it")
    } catch (e) { return true; }
  }
  function isTablet() {
    var s = window.screen || {};
    var short = Math.min(s.width || 0, s.height || 0);
    var coarse = false;
    try { coarse = window.matchMedia('(pointer: coarse)').matches; } catch (e) { /* old browser */ }
    return coarse && short >= 700;
  }
  var lastTab = null;
  function updateTablet() {
    var on = isTablet() && tabletWanted();
    var side = on && isSideways();
    var mode = !on ? 'off' : side ? 'side' : 'up';
    if (mode === lastTab) return;
    lastTab = mode;
    root.classList.toggle('gh-tablet', on);
    root.classList.toggle('gh-tablet-up', mode === 'up');
    root.classList.toggle('gh-tablet-side', mode === 'side');
    if (!meta) return;
    var want = origMeta;
    if (mode === 'up') {
      var s = window.screen;
      var short = Math.min(s.width, s.height), long = Math.max(s.width, s.height);
      var z = Math.max(1, long / PHONE_H);
      var w = Math.round(short / z);
      var sc = Math.round((short / w) * 1000) / 1000;
      want = 'width=' + w + ', initial-scale=' + sc + ', minimum-scale=' + sc + ', maximum-scale=' + sc + ', user-scalable=no'
        + (/viewport-fit=cover/.test(origMeta) ? ', viewport-fit=cover' : '');
    }
    if (meta.getAttribute('content') !== want) meta.setAttribute('content', want);
  }
  function updateAll() { update(); updateTablet(); }

  updateAll();
  try { if (window.screen.orientation && window.screen.orientation.addEventListener) window.screen.orientation.addEventListener('change', updateAll); } catch (e) { /* not supported */ }
  window.addEventListener('orientationchange', updateAll);
  window.gamehubSideways = function () { return last === true; };
  window.gamehubTablet = function () { return lastTab; };
})();

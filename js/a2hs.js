// a2hs.js — hub-wide "Add to Home Screen" prompt. Standalone launch (no browser
// chrome) looks and plays much better than a browser tab, so on a mobile browser
// tab we suggest installing, once, as a dismissible bottom sheet. Never shown
// mid-game, never shown once already standalone. Persists nothing but the
// dismissal flag.

import { getLang, makeT } from './i18n.js';
import STRINGS from './strings.js';

const t = makeT(STRINGS);

// NEW LOOK (2026-12-11, Matt: "build it" on docs/mockups/first-run; RELEASED the same day, "release it"): a sheet
// that stands out from the launcher, "Add to Home Screen", and each step drawn as the browser's own bar or menu
// row with the thing to tap ringed, EN/ES. Same switch as the name gate (js/name-gate.js firstRunV2: on for
// everyone; ?firstrun=old puts one browser back); read here directly so this file does not pull the gate's imports.
function v2On() {
  try {
    const q = location.search || '';
    if (/[?&]firstrun=old\b/.test(q)) localStorage.setItem('gamehub.firstRunPreview.v1', '0');
    else if (/[?&]firstrun=new\b/.test(q)) localStorage.setItem('gamehub.firstRunPreview.v1', '1');
    return localStorage.getItem('gamehub.firstRunPreview.v1') !== '0';
  } catch { return true; }
}

const DISMISS_KEY = 'hub-a2hs-dismissed-v1';
const SHOW_DELAY_MS = 1500;

// Android's native install flow. Must be captured at page load: the event only
// fires once and calling preventDefault() early is what lets us replay it later
// via a button tap instead of losing it to the browser's own mini-infobar.
let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
});

function isDismissed() {
  try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch { return true; }
}
function setDismissed() {
  try { localStorage.setItem(DISMISS_KEY, '1'); } catch { /* best-effort */ }
}

function isStandalone() {
  try {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  } catch { return false; }
}

// iPadOS 13+ Safari sends a desktop-looking UA ("Macintosh...") but is still a
// touch device; maxTouchPoints is the tell.
function isIOS() {
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1);
}

function isMobileDevice() {
  const ua = navigator.userAgent || '';
  if (!isIOS() && !/Android/i.test(ua)) return false;
  let coarse = false;
  try { coarse = window.matchMedia('(pointer: coarse)').matches; } catch { /* ignore */ }
  const small = Math.min(window.innerWidth, window.innerHeight) <= 820;
  return coarse || small;
}

function platform() {
  if (isIOS()) return (navigator.userAgent || '').includes('CriOS') ? 'ios-chrome' : 'ios-safari';
  if (/Android/i.test(navigator.userAgent || '')) return 'android-chrome';
  return null;
}

// Never mid-game, and never stacked on top of another hub overlay (first-run
// name gate, leave-game confirm) that might already be open.
function onLauncherScreen() {
  const game = document.querySelector('[data-role="game"]');
  const confirmBox = document.querySelector('[data-role="confirm"]');
  if (game && !game.hidden) return false;
  // The name gate moved out of the hub shell into js/name-gate.js (2026-07-31): it is now its own
  // element appended to <body>, present only while open, instead of a [data-role="firstrun"] node
  // in the hub markup toggled with `hidden`. Its mere PRESENCE is the "open" signal.
  if (document.querySelector('.ng-root')) return false;
  if (confirmBox && !confirmBox.hidden) return false;
  return true;
}

function stepHTML(text, img) {
  const shot = img
    ? `<img class="hub-a2hs-shot" src="${img}" alt="" loading="lazy" onerror="this.remove()">`
    : '';
  return `<li class="hub-a2hs-step">${shot}<span>${text}</span></li>`;
}

function bodyFor(p) {
  if (p === 'ios-safari') {
    return `<ol class="hub-a2hs-steps">
      ${stepHTML('Tap the Share button', 'icons/a2hs/ios-safari-share.png')}
      ${stepHTML('Then tap "Add to Home Screen"', 'icons/a2hs/ios-safari-add.png')}
    </ol>`;
  }
  if (p === 'ios-chrome') {
    return `<ol class="hub-a2hs-steps">
      ${stepHTML('Tap the Share button in the address bar', 'icons/a2hs/ios-chrome-share.png')}
      ${stepHTML('Then tap "Add to Home Screen"', 'icons/a2hs/ios-chrome-add.png')}
    </ol>`;
  }
  // android-chrome
  if (deferredPrompt) {
    return `<button type="button" class="hub-cbtn hub-cbtn-primary hub-a2hs-install" data-role="a2hs-install">Install</button>`;
  }
  return `<ol class="hub-a2hs-steps hub-a2hs-steps-text">
    ${stepHTML('Open the menu (⋮)')}
    ${stepHTML('Then tap "Add to Home Screen"')}
  </ol>`;
}

// --- the new sheet's pictures (inline SVG, drawn in the browser's own layout; no image files) ---
const IC = {
  share: '<svg viewBox="0 0 32 32"><path d="M16 20V4M10 9l6-6 6 6M9 14H7v14h18V14h-2"/></svg>',
  plus: '<svg viewBox="0 0 32 32"><rect x="5" y="5" width="22" height="22" rx="5"/><path d="M16 11v10M11 16h10"/></svg>',
  back: '<svg viewBox="0 0 32 32"><path d="M20 6l-10 10 10 10"/></svg>',
  fwd: '<svg viewBox="0 0 32 32" class="dim"><path d="M12 6l10 10-10 10"/></svg>',
  book: '<svg viewBox="0 0 32 32"><path d="M16 9c-3-2-7-2-11-1v17c4-1 8-1 11 1 3-2 7-2 11-1V8c-4-1-8-1-11 1zM16 9v17"/></svg>',
  tabs: '<svg viewBox="0 0 32 32"><rect x="5" y="10" width="17" height="17" rx="4"/><path d="M11 6h12a4 4 0 0 1 4 4v12"/></svg>',
  phone: '<svg viewBox="0 0 32 32"><rect x="8" y="3" width="16" height="26" rx="3"/><path d="M16 11v8M12 15h8"/></svg>',
  dots: '<svg viewBox="0 0 32 32" class="fill"><circle cx="7" cy="16" r="2.6"/><circle cx="16" cy="16" r="2.6"/><circle cx="25" cy="16" r="2.6"/></svg>',
  vdots: '<svg viewBox="0 0 32 32" class="fill"><circle cx="16" cy="7" r="2.6"/><circle cx="16" cy="16" r="2.6"/><circle cx="16" cy="25" r="2.6"/></svg>',
};
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ring = (h) => `<span class="hub-a2-ring">${h}</span>`;
const url = () => `<span class="hub-a2-url">${esc(location.hostname || 'game hub')}</span>`;
const row = (text, icon, iconFirst) => `<div class="hub-a2-pic hub-a2-hit">${iconFirst ? icon : ''}<span class="hub-a2-rowt">${esc(text)}</span>${iconFirst ? '' : icon}</div>`;
function picsFor(p) {
  const add = row(t('a2hs_row'), IC.plus);
  // Safari from iOS 26: the bar is back, the address, and "..."; Share is inside "...".
  if (p === 'ios-safari-26') return [`<div class="hub-a2-pic">${IC.back}${url()}${ring(IC.dots)}</div>`, row(t('a2hs_share'), IC.share), add];
  if (p === 'ios-safari') return [`<div class="hub-a2-pic hub-a2-tb">${IC.back}${IC.fwd}${ring(IC.share)}${IC.book}${IC.tabs}</div>`, add];
  if (p === 'ios-chrome') return [`<div class="hub-a2-pic">${ring(IC.share)}${url()}${IC.dots}</div>`, add];
  return [`<div class="hub-a2-pic">${url()}${ring(IC.vdots)}</div>`, row(t('a2hs_row_android'), IC.phone, true)];
}
function showSheetV2(p) {
  // Safari says "Version/26" from iOS 26 on (its OS number in the same string is frozen, so it cannot be used).
  if (p === 'ios-safari') { const m = /Version\/(\d+)/.exec(navigator.userAgent || ''); if (m && Number(m[1]) >= 26) p = 'ios-safari-26'; }
  const oneTap = p === 'android-chrome' && deferredPrompt;
  const box = document.createElement('div');
  box.className = 'hub-a2hs hub-a2-v2';
  box.innerHTML = `
    <div class="hub-a2hs-scrim" data-role="a2hs-away"></div>
    <div class="hub-a2hs-sheet" role="dialog" aria-modal="true" aria-label="${esc(t('a2hs_title'))}" lang="${esc(getLang())}">
      <button type="button" class="hub-a2hs-close" data-role="a2hs-dismiss" aria-label="${esc(t('a2hs_close'))}">&times;</button>
      <h2 class="hub-a2hs-title">${esc(t('a2hs_title'))}</h2>
      ${oneTap ? `<button type="button" class="hub-a2-add" data-role="a2hs-install">${esc(t('a2hs_add'))}</button>`
        : `<ol class="hub-a2-steps">${picsFor(p).map((h, i) => `<li><span class="hub-a2-n">${i + 1}</span>${h}</li>`).join('')}</ol>`}
    </div>`;
  document.body.appendChild(box);
  // Only the X puts it away for good. A tap on the launcher behind it just closes it until the next open
  // (before, any stray tap there hid the instructions for ever).
  box.querySelector('[data-role="a2hs-away"]').addEventListener('click', () => box.remove());
  box.querySelector('[data-role="a2hs-dismiss"]').addEventListener('click', () => { setDismissed(); box.remove(); });
  const installBtn = box.querySelector('[data-role="a2hs-install"]');
  if (installBtn) {
    installBtn.addEventListener('click', async () => {
      installBtn.disabled = true;
      try {
        if (deferredPrompt) { deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; }
      } catch { /* ignore */ }
      setDismissed();
      box.remove();
    });
  }
}

function showSheet(p) {
  if (v2On()) { showSheetV2(p); return; }
  const box = document.createElement('div');
  box.className = 'hub-a2hs';
  box.innerHTML = `
    <div class="hub-a2hs-scrim" data-role="a2hs-dismiss"></div>
    <div class="hub-a2hs-sheet" role="dialog" aria-modal="true" aria-label="Add to Home Screen">
      <button type="button" class="hub-a2hs-close" data-role="a2hs-dismiss" aria-label="Dismiss">&times;</button>
      <h2 class="hub-a2hs-title">Play it from your Home Screen</h2>
      <p class="hub-a2hs-line">Full screen, no browser bars. Add it once and launch it like an app.</p>
      ${bodyFor(p)}
    </div>`;
  document.body.appendChild(box);

  const dismiss = () => { setDismissed(); box.remove(); };
  box.querySelectorAll('[data-role="a2hs-dismiss"]').forEach((el) => el.addEventListener('click', dismiss));

  const installBtn = box.querySelector('[data-role="a2hs-install"]');
  if (installBtn) {
    installBtn.addEventListener('click', async () => {
      installBtn.disabled = true;
      try {
        if (deferredPrompt) {
          deferredPrompt.prompt();
          await deferredPrompt.userChoice;
          deferredPrompt = null;
        }
      } catch { /* ignore */ }
      dismiss();
    });
  }
}

// After the initial delay, another hub overlay (most commonly the first-run
// name gate on a brand-new browser/device) may still be covering the
// launcher, or the user may be mid-game. Don't just give up — that silently
// skipped the prompt for every first-time visitor, exactly the audience it's
// most worth showing to. Wait for the launcher to clear and show then.
//
// This used to be a MutationObserver on document.body's whole subtree, but
// that stayed attached for the rest of the session whenever the check landed
// mid-game (onLauncherScreen() never goes true until the user backs out), and
// every game rebuilds DOM via innerHTML on nearly every move — so the
// callback (a localStorage read, a matchMedia call, three document-wide
// querySelectors) fired constantly on the main thread while cards animated.
// Nothing here needs mutation-level latency; a slow poll is effectively free
// and can't scale with gameplay DOM churn.
let waitTimer = null;
function whenOnLauncher(cb) {
  if (onLauncherScreen()) { cb(); return; }
  if (waitTimer !== null) clearInterval(waitTimer);
  waitTimer = setInterval(() => {
    if (isDismissed() || isStandalone()) { clearInterval(waitTimer); waitTimer = null; return; }
    if (onLauncherScreen()) { clearInterval(waitTimer); waitTimer = null; cb(); }
  }, 2000);
}

/** Mount the hub-wide Add-to-Home-Screen prompt. Call once at page load. */
export function initA2HSPrompt() {
  if (isDismissed() || isStandalone() || !isMobileDevice()) return;
  const p = platform();
  if (!p) return;
  setTimeout(() => {
    if (isDismissed() || isStandalone()) return;
    whenOnLauncher(() => {
      if (isDismissed() || isStandalone()) return;
      showSheet(p);
    });
  }, SHOW_DELAY_MS);
}

export default { initA2HSPrompt };

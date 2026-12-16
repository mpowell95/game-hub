// word-weaver/js/ui.js - the screens: the crossword, the letter wheel (swipe to spell), the hint and
// shuffle buttons, the extra-words chip and sheet, How to play, the level-done screen, the save and
// the module contract. What a word means, the hint and the stars live in engine.js; nothing here
// decides anything about the puzzle.
//
// WORD WEAVER (word-weaver/CLAUDE.md): a Wordscapes-style crossword. Four difficulties (bands of one
// ladder), each played in order, no replays. Opening the game lands on the setup screen (the points, the
// four difficulties, Play).
//
// THE MODULE CONTRACT: init / destroy / isInProgress (docs/BUILDING-A-GAME.md).
// isInProgress() RETURNS FALSE, DELIBERATELY: the level is written to `gamehub.wordweaver.save.v2` after
// every accepted word and every hint, so leaving is lossless.
import '../../js/theme.js';   // side effect: stamps .gh-dark so the standalone page themes too
import { onViewportResize } from '../../js/viewport.js';
import { makeT, onLangChange, getLang } from '../../js/i18n.js';
import { diffShapeSVG } from '../../js/difficulty-tiers.js';
import { recordWordWeaver, recordWordWeaverHint, recordWordWeaverBuy, recordWordWeaverDaily, recordWordWeaverDailyHint, withMode, loadStats } from '../../js/game-stats.js';
import { WW_TIERS, WW_BAND_START, wwBandOf, wwBandEnd, wwLevels, wwHints, wwPoints, wwBalance, WW_PRICE, wwDaily, wwDailyHints } from '../../js/word-weaver-points.js';
import { loadIndex, loadLevel, bonusCells, cellsOf, applyWord, claimCovered, hintCell, hintWordCells, emptyCells, starsFor, isDone, cleanState, freshState, foundCells, loadDailyData, dailyLevel } from './engine.js';
import { today, dayNumber, dateOfDay, dailyAttempt, dailyAttempts, writeDailyAttempt, clockStart, clockPause, clockResume, clockSolve, perfNow } from './daily.js';
import { postDaily, readMyStart, watchDaily, shownRows, fmtSec } from './board.js';
import { myCode } from '../../js/messages.js';
import { loadProfile } from '../../js/profile-store.js';
import STRINGS from './strings.js';

const t = makeT(STRINGS);
// Admin devices only (2026-12-15 test-play): the hub's back steps back inside the game (see `back()`); short-phone grid fit.
// RELEASED to everyone 2026-12-16 (Matt: "Make all live for everyone"): the 2026-12-15 fixes were admin devices only until then.
const admFix = () => true;
// The test seam (window.__wwTest) exists only on a dev server: on the live site it would let anyone
// solve every level from the console (the way Gridlock's does not).
const DEV_HOST = (() => { try { return /^(localhost|127\.0\.0\.1)$/.test(location.hostname); } catch { return false; } })();
const DATA = new URL('../data/', import.meta.url);
// The SPANISH ladder (2026-10-29, Matt: "Yes, build Spanish puzzles"): its own levels (tools/build-word-weaver-es.mjs),
// its own save and its own stats map (`ww.es`), so English progress never moves. The puzzle language is this phone's
// EN/ES button on the setup screen, else the hub's language (Spelling Bee's rule); the screens keep the hub's language.
const DATA_ES = new URL('../data/es/', import.meta.url);
const LANG_KEY = 'gamehub.wordweaver.lang.v1';
const dataOf = (lang) => (lang === 'es' ? DATA_ES : DATA);
function wordLang() {
  try { const v = localStorage.getItem(LANG_KEY); if (v === 'en' || v === 'es') return v; } catch { /* the hub's */ }
  return getLang() === 'es' ? 'es' : 'en';
}

// --- persistence ---------------------------------------------------------------------------------
// SETTINGS `gamehub.wordweaver.v1` = { band }: the difficulty picked on the setup screen.
// SAVE v2 `gamehub.wordweaver.save.v2` = { easy, medium, hard, expert: attempt | null, migrated: 1 }, one attempt
//   per difficulty; attempt = { v: 1, n, found: [grid words], extra: [extra words], hints, revealed: ['r,c', ...],
//   recorded }. Written after every accepted word and every hint.
// SAVE v1 `gamehub.wordweaver.save.v1` (the first build: one attempt, no difficulties) is READ ONCE into the
//   difficulty its level falls in, then never written or deleted (THE LAW rules 3 and 5).
// BEST `gamehub.wordweaver.best.v1` (the first build's furthest level) is no longer read or written; it stays
//   as stored (rule 5). Where a player stands is now their stats store's `ww.lv` (the levels completed).
// SAVE es `gamehub.wordweaver.es.save.v1` (2026-10-29): the SPANISH ladder's attempts, the v2 shape (no migration).
// PENDING: [{ n, hints, extra, lang? }] completions the recorder refused (its rate gate); retried on every open,
//          removed only after the recorder took them. They count as completed. `lang: 'es'` = a Spanish level.
const SETTINGS_KEY = 'gamehub.wordweaver.v1';
const OLD_SAVE_KEY = 'gamehub.wordweaver.save.v1';
const SAVE_KEY = 'gamehub.wordweaver.save.v2';
const SAVE_KEY_ES = 'gamehub.wordweaver.es.save.v1';
const PENDING_KEY = 'gamehub.wordweaver.pending.v1';
const SAVE_V = 1;
const TIER_NUM = { easy: 1, medium: 2, hard: 3, expert: 4 };

const reduceMotion = () => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

function readObj(key) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}
function writeJSON(key, v, what) {
  try { localStorage.setItem(key, JSON.stringify(v)); return true; } catch (err) { console.error(`[word-weaver] ${what} NOT saved`, err); return false; }
}

function loadBand() {
  const v = readObj(SETTINGS_KEY);
  return v && WW_TIERS.includes(v.band) ? v.band : 'easy';
}
function saveBand(band) {
  writeJSON(SETTINGS_KEY, { ...(readObj(SETTINGS_KEY) || {}), band }, 'difficulty');
}

/** The attempts, one per difficulty. The first build's single save is carried across ONCE, into the
 *  difficulty its level falls in, with its words, hints and cells exactly as stored. */
function loadSaves(lang = 'en') {
  if (lang === 'es') return readObj(SAVE_KEY_ES) || {};
  const cur = readObj(SAVE_KEY);
  if (cur && cur.migrated) return cur;
  const all = cur || {};
  const old = readObj(OLD_SAVE_KEY);
  const n = old ? Math.floor(Number(old.n)) : 0;
  if (old && old.v === SAVE_V && n >= 1) {
    const band = wwBandOf(n);
    if (!all[band]) {
      all[band] = { v: SAVE_V, n, found: old.found, extra: old.extra, hints: old.hints, revealed: old.revealed, recorded: old.recorded === true };
      if (!readObj(SETTINGS_KEY)) saveBand(band);        // a player already at a harder level opens on that difficulty
    }
  }
  all.migrated = 1;
  const ok = writeJSON(SAVE_KEY, all, 'level progress (migration)');
  const back = readObj(SAVE_KEY);
  if (!ok || !back || back.migrated !== 1) console.error('[word-weaver] the first build\'s save was not carried across; it is untouched and will be read again');
  return all;
}
/** The saved attempt of a difficulty (in one language's ladder), or null. */
function attemptOf(band, lang = 'en') {
  const a = loadSaves(lang)[band], n = a ? Math.floor(Number(a.n)) : 0;
  return a && a.v === SAVE_V && n >= 1 && wwBandOf(n) === band ? a : null;
}
function writeAttempt(band, attempt, lang = 'en') {
  const all = loadSaves(lang);
  all[band] = attempt;
  return writeJSON(lang === 'es' ? SAVE_KEY_ES : SAVE_KEY, all, 'level progress');
}

/** Every level of one ladder this phone has completed: its stats store plus completions the recorder has not taken yet. */
function completedLevels(lang = 'en') {
  const done = new Set();
  try { for (const k of Object.keys(wwLevels(loadStats().games.wordweaver, lang))) done.add(+k); } catch { /* none */ }
  for (const e of readPending()) if ((e.lang === 'es' ? 'es' : 'en') === lang) done.add(Math.floor(e.n));
  return done;
}
/** Where a difficulty stands: the attempt in progress, else its lowest level not yet completed.
 *  { n, finished } (finished: every level of the band is done; n is then past its end). */
function bandNext(band, total, lang = 'en') {
  const done = completedLevels(lang), end = wwBandEnd(band, total);
  const a = attemptOf(band, lang);
  if (a && !done.has(Math.floor(a.n)) && a.n <= end) return { n: Math.floor(a.n), finished: false };
  let n = WW_BAND_START[band];
  while (n <= end && done.has(n)) n++;
  return { n, finished: n > end };
}

/** Bonus stars found but not in the stats store yet (2026-11-02, the setup screen's balance): the refused queue, every
 *  unfinished or unrecorded ladder attempt (both languages, every band) and every unrecorded daily. Each counts ONCE: a
 *  ladder attempt is `recorded` once the recorder took it OR it went to the queue. `cur` = the level on screen, read
 *  from memory instead of its save (they match; memory is never behind). Never throws. */
function pendingBonuses(cur) {
  const n = (v) => Math.max(0, Math.floor(Number(v)) || 0);
  const len = (a) => (Array.isArray(a) ? a.length : 0);
  const of = (a) => len(a.extra) + Math.min(3, len(a.sym));
  let sum = 0;
  try { for (const e of readPending()) sum += n(e.extra) + n(e.sym); } catch { /* none */ }
  for (const lang of ['en', 'es']) {
    let done = new Set();
    try { done = completedLevels(lang); } catch { /* none */ }
    for (const band of WW_TIERS) {
      let a = null;
      try { a = attemptOf(band, lang); } catch { a = null; }
      // A saved attempt whose level is already in the store or the queue is counted there, never twice.
      if (a && done.has(Math.floor(Number(a.n)))) a = null;
      if (cur && !cur.daily && cur.band === band && cur.lang === lang) a = cur.st;
      if (a && a.recorded !== true) sum += of(a);
    }
  }
  try {
    for (const [key, a0] of dailyAttempts()) {
      const a = cur && cur.daily === key ? { ...a0, ...cur.st, recorded: a0.recorded || cur.st.recorded } : a0;
      if (!a.recorded) sum += of(a);
    }
  } catch { /* none */ }
  if (cur && cur.daily) { try { if (!dailyAttempt(cur.daily) && !cur.st.recorded) sum += of(cur.st); } catch { /* none */ } }
  return sum;
}

function readPending() {
  try {
    const a = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
    return Array.isArray(a) ? a.filter((e) => e && Number(e.n) >= 1) : [];
  } catch { return []; }
}
/** Hand every queued completion to the recorder again; keep the ones it still refuses. */
function flushPending() {
  const list = readPending();
  if (!list.length) return;
  const left = [];
  for (const e of list) {
    let ok = null;
    const n = Math.floor(e.n), lang = e.lang === 'es' ? 'es' : 'en';
    try { ok = withMode({ mode: 'ladder', lang }, wwBandOf(n), () => recordWordWeaver(n, { hints: Math.max(0, Math.floor(e.hints) || 0), extra: Math.max(0, Math.floor(e.extra) || 0), sym: Math.max(0, Math.floor(e.sym) || 0), ...(lang === 'es' ? { lang: 'es' } : {}) })); } catch (err) { console.error('[word-weaver] queued level not recorded', err); }
    if (!ok) left.push(e);
  }
  if (left.length !== list.length) writeJSON(PENDING_KEY, left, 'queued levels');
}

/** THE DAILY PUZZLE (2026-11-02): every finished day the recorder has not taken yet is handed to it again (with its
 *  mode), and every recorded day whose result is not on the board yet is posted again. Nothing is removed. */
function recordDailyAttempt(key, a, more) {
  const lang = key.slice(0, 2) === 'es' ? 'es' : 'en';
  const len = (x) => (Array.isArray(x) ? x.length : 0);
  let res = null;
  try {
    res = withMode({ mode: 'daily', lang }, 'daily', () => recordWordWeaverDaily(key, { hints: Math.max(0, Math.floor(a.hints) || 0), extra: len(a.extra), sym: len(a.sym), ms: Math.max(0, Math.floor(a.sec) || 0) * 1000 }), () => ({ log: () => ({ daily: key, found: a.found || [], extra: a.extra || [], sym: a.sym || [], revealed: a.revealed || [], hints: a.hints | 0, free: a.free | 0, secs: a.sec | 0, ...(typeof more === 'function' ? more() || {} : {}) }) }));
  } catch (err) { console.error('[word-weaver] daily puzzle NOT recorded yet; retried on the next open', err); }
  if (!res) { console.error('[word-weaver] daily puzzle not recorded (refused); retried on the next open', key); return false; }
  return writeDailyAttempt(key, { recorded: true });
}
function postDailyAttempt(key, a) {
  const h = Math.max(0, Math.floor(a.hints) || 0);
  return postDaily(key, { stars: starsFor(h), hints: h, sec: Math.max(0, Math.floor(a.sec) || 0) }).then((r) => {
    if (r === 'done') writeDailyAttempt(key, { posted: 1 });
    return r;
  }).catch(() => false);
}
function flushDaily() {
  for (const [key, a] of dailyAttempts()) {
    if (!a.done) continue;
    if (!a.recorded) recordDailyAttempt(key, a);
    const b = dailyAttempt(key);
    if (b && b.recorded && !b.posted) postDailyAttempt(key, b);
  }
}
/** Has this phone finished the day's puzzle `key`? (its save, or its stats store) */
function dailyDone(key) {
  const a = dailyAttempt(key);
  if (a && a.done) return true;
  try { return !!wwDaily(loadStats().games.wordweaver)[key]; } catch { return false; }
}

// --- drawings ------------------------------------------------------------------------------------

const SVGA = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const ICON_SHUFFLE = `<svg ${SVGA}><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8"/><path d="M4 3v5h5"/><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16"/><path d="M20 21v-5h-5"/></svg>`;
const ICON_BULB = `<svg ${SVGA}><path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1.1 2.2h5c.1-1 .5-1.7 1.1-2.2A6 6 0 0 0 12 3z"/></svg>`;
const ICON_BACK = `<svg ${SVGA}><path d="M15 5l-7 7l7 7"/></svg>`;
const ICON_ERASE = `<svg ${SVGA}><path d="M21 5H9l-6 7 6 7h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z"/><path d="M17.5 9.5l-5 5M12.5 9.5l5 5"/></svg>`;
const STAR_D = 'M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z';
const ICON_STAR = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${STAR_D}"/></svg>`;
const ICON_CAL = `<svg ${SVGA}><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>`;
const ICON_TROPHY = `<svg ${SVGA}><path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4"/><path d="M12 13v4M9 20h6M10 17h4"/></svg>`;
const starRow = (n, cls = 'ww-star') => [0, 1, 2].map((k) => `<svg viewBox="0 0 24 24" class="${cls}${k < n ? ' is-on' : ''}" aria-hidden="true"><path d="${STAR_D}"/></svg>`).join('');
// A star square (2026-11-02): a tile with a star on it, for the done screen's "squares collected".
const ICON_SQUARE = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1.5" y="1.5" width="21" height="21" rx="4" fill="#fff"/><path d="${STAR_D}" fill="currentColor" transform="translate(4.2 4.2) scale(.65)"/></svg>`;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// The wheel is drawn in a 240 x 240 box (the mockup's numbers): letters sit on a ring of radius 78,
// 27 across the visible disc of a letter, 31 as the touch radius (62 of 240 units: 58px on a 224px wheel).
// Bigger letters (Matt, 2026-10-29: "Improve the letters... make it larger"): ring 80, letter 54 units (was 40), the
// picked disc 31, touch radius 33 (seven letters stay 69 units apart, so touch areas never overlap).
const RING = 82, LETTER_R = 33, HIT_R = 34, DISC_R = 117;   // 2026-10-30: Wordscapes' proportions (ring 70% of the disc)
// TAP TO SELECT (Matt, 2026-10-29: "allow for selecting letters in addition to swiping"): the centre's check enters
// the tapped word; it sits inside the ring's free middle (letters start 47 units out).
// The check is quiet (Matt, 2026-10-29: the gold check "is distracting"): small, ink with a white tick, so gold only ever
// means a picked letter; it shows (and works) only once a word is long enough to enter (3 letters).
const GO_R = 19, GO_HIT = 30, GO_MIN = 3;

// --- the game ------------------------------------------------------------------------------------

class WordWeaver {
  constructor(container) {
    this.container = container;
    this.timers = [];
    this.view = 'setup';         // setup | play | done | bandDone | soon | fail
    this.band = loadBand();
    this.lang = wordLang();      // the puzzle language: 'en' | 'es'
    this.count = null;           // how many levels exist (data/index.json), once read
    this.level = null;
    this.st = freshState();
    this.n = 1;
    this.order = [];             // wheel slot -> index into level.l
    this.sel = [];               // wheel letters picked so far (indices into level.l)
    this.drag = null;
    this.tail = null;            // the finger's place in wheel units while swiping
    this.finishing = false;
    this.seq = 0;
    this.dead = false;
    this.cells = new Map();      // 'r,c' -> grid cell element
    this.cell = 0;
    this.daily = null;           // the DAILY puzzle on screen: { key, lang, day, date }, else null (a ladder level)
    this.wantDaily = false;      // the last open asked for the daily (Try again opens it again)
    this.dclk = null;            // performance.now() since the daily's clock last ran on screen, else null
    this.board = [];             // the daily's board rows (codes stay here, never in the page)
    this.offBoard = null;
  }

  mount() {
    this.container.innerHTML = '<div class="ww-root"></div>';
    this.root = this.container.querySelector('.ww-root');
    if (admFix()) this.root.classList.add('ww-adm');   // admin devices only: the 2026-12-15 look fixes (css/word-weaver.css, .ww-adm)
    this._onClick = (ev) => this._handleClick(ev);
    this._onKey = (ev) => this._handleKey(ev);
    this._onDown = (ev) => this._pointerDown(ev);
    this._onMove = (ev) => this._pointerMove(ev);
    this._onUp = (ev) => this._pointerUp(ev);
    this.root.addEventListener('click', this._onClick);
    this.root.addEventListener('pointerdown', this._onDown);
    this.root.addEventListener('pointermove', this._onMove);
    this.root.addEventListener('pointerup', this._onUp);
    this.root.addEventListener('pointercancel', this._onUp);
    document.addEventListener('keydown', this._onKey);
    // The daily's clock (2026-11-02): it keeps counting while away, charged when the puzzle is back on screen.
    this._onVis = () => { if (document.visibilityState === 'hidden') this._dailyHold(); else this._dailyRun(); };
    document.addEventListener('visibilitychange', this._onVis);
    this.offResize = onViewportResize(() => { this._positionRoot(); this._layout(); });
    this.offLang = onLangChange(() => this._render());
    this._positionRoot();
    try { flushPending(); } catch (err) { console.error('[word-weaver] queued levels', err); }
    try { loadSaves(); } catch (err) { console.error('[word-weaver] saves', err); }   // the first build's save is carried across now, so its difficulty is the one picked
    try { flushDaily(); } catch (err) { console.error('[word-weaver] daily puzzles', err); }
    this.band = loadBand();
    this._render();
    // The setup screen's Play button needs to know how many levels exist: repaint when that is known.
    this._loadCount();
  }

  /** How many levels the current language's ladder has (its index.json); the setup screen repaints when known. */
  _loadCount() {
    const lang = this.lang;
    loadIndex(dataOf(lang)).then((idx) => {
      if (this.dead || lang !== this.lang) return;
      this.count = idx ? idx.count : null;
      if (this.view === 'setup') this._render();
    });
  }

  /** The EN/ES button (setup screen, and the play screen's top row like Spelling Bee's, 2026-10-29): the other
   *  ladder, with its own levels, save and progress. In a level, every word is already saved, so the level is
   *  left as it is and the other ladder opens at its place in the same difficulty. */
  _switchLang() {
    const lang = this.lang === 'es' ? 'en' : 'es';
    try { localStorage.setItem(LANG_KEY, lang); } catch (err) { console.error('[word-weaver] language choice not saved', err); }
    if (this.view === 'setup') {
      this.lang = lang;
      this.count = null;
      this._render();
      this._loadCount();
      return;
    }
    if (this.daily) { this._openDaily(lang); return; }   // a daily: the other language's daily
    const nx = bandNext(this.band, Infinity, lang);
    if (nx.finished) { this.seq++; this._leaveLevel(lang); this.view = 'bandDone'; this._render(); return; }
    this._open(nx.n, lang);
  }

  /** Stop everything the level on screen had running and make `lang` the puzzle language. */
  _leaveLevel(lang) {
    for (const id of this.timers) clearTimeout(id);
    this.timers = [];
    this.drag = null;
    this.finishing = false;
    this.pillTimer = 0;
    this._closeModal();
    this.lang = lang;
    this.count = null;
    this._loadCount();
  }

  /** Admin devices only: the hub's back (button or swipe) closes a sheet or steps from a level back to the setup screen,
   *  as Word Ladder's does, instead of leaving to the launcher. Returns true when it stepped back itself. Nothing is lost:
   *  every word and hint is already saved. */
  back() {
    if (!admFix() || !this.root) return false;
    const m = this.root.querySelector('.ww-modal');
    if (m && !m.hidden) { this._closeModal(); return true; }
    if (this.picking) { this._endPick(); return true; }
    if (this.view !== 'setup') { this._toSetup(); return true; }
    return false;
  }
  _backLabel(step) {
    if (!admFix() || step === this._backStep) return;
    this._backStep = step;
    try { window.dispatchEvent(new CustomEvent('gamehub:backlabel', { detail: step })); } catch { /* old browser */ }
  }

  destroy() {
    if (this._ptsSet) { try { document.documentElement.style.removeProperty('--gh-ptsgain-top'); } catch { /* no DOM */ } }   // only if this (admin) game set it
    this._dailyHold();
    this._stopBoard();
    if (this._onVis) document.removeEventListener('visibilitychange', this._onVis);
    this.dead = true;
    for (const id of this.timers) clearTimeout(id);
    this.timers = [];
    document.removeEventListener('keydown', this._onKey);
    if (this.root) {
      this.root.removeEventListener('click', this._onClick);
      this.root.removeEventListener('pointerdown', this._onDown);
      this.root.removeEventListener('pointermove', this._onMove);
      this.root.removeEventListener('pointerup', this._onUp);
      this.root.removeEventListener('pointercancel', this._onUp);
    }
    if (this.ro) { this.ro.disconnect(); this.ro = null; }
    if (this.offResize) this.offResize();
    if (this.offLang) this.offLang();
    try { delete window.__wwTest; } catch { /* no window */ }
    this.container.innerHTML = '';
  }

  _later(fn, ms) {
    const id = setTimeout(() => { this.timers = this.timers.filter((x) => x !== id); if (!this.dead) fn(); }, ms);
    this.timers.push(id);
    return id;
  }
  _cancel(id) {
    clearTimeout(id);
    this.timers = this.timers.filter((x) => x !== id);
  }

  /** Gridlock's / Arrow Maze's technique: a fixed root measured against the mount point; in the hub's
   *  immersive mode it runs edge to edge and the top row starts right of the floating back button.
   *  The BOTTOM is `bottom: 0`, never a height measured from the viewport. */
  _positionRoot() {
    if (!this.root || !this.container) return;
    const r = this.container.getBoundingClientRect();
    this.root.style.left = Math.round(r.left) + 'px';
    this.root.style.width = Math.round(r.width || window.innerWidth || 0) + 'px';
    this.root.style.bottom = '0px';
    this.root.style.height = 'auto';
    const back = document.querySelector('.hub-top-immersive .hub-back');
    const b = back && back.getBoundingClientRect();
    if (b && b.width && b.height) {
      this.root.classList.add('is-immersive');
      this.root.style.left = '0px';
      this.root.style.width = (document.documentElement.clientWidth || window.innerWidth || 0) + 'px';
      this.root.style.top = '0px';
      this.root.style.setProperty('--ww-top', Math.max(0, Math.round(b.top + (b.height - 44) / 2)) + 'px');
      this.root.style.setProperty('--ww-inset', Math.max(0, Math.round(b.right + 6)) + 'px');
      return;
    }
    this.root.classList.remove('is-immersive');
    this.root.style.top = Math.max(0, Math.round(r.top)) + 'px';
  }

  // --- opening a level ----------------------------------------------------------------------------

  /** Load level n and show it: the saved state if the save is for this level, else a fresh one. Past the
   *  last level is the "More levels soon" state; an unreadable level is "Can't load" with a retry. */
  async _open(n, lang = this.lang) {
    const seq = ++this.seq;
    this.wantDaily = false;
    // Nothing about the level on screen changes until the new one has loaded (2026-10-29): while it loads, the
    // old level is still playable and saves under ITS number and language (the in-game EN/ES switch).
    const lv = await loadLevel(n, dataOf(lang));
    if (this.dead || seq !== this.seq) return;
    const commit = () => {
      this._leaveDaily();
      if (lang !== this.lang) this._leaveLevel(lang);
      this.n = n;
      this.band = wwBandOf(n);
    };
    if (!lv) {
      const idx = await loadIndex(dataOf(lang));
      if (this.dead || seq !== this.seq) return;
      commit();
      this.level = null;
      this.view = idx && n > idx.count ? 'soon' : 'fail';
      this._render();
      return;
    }
    commit();
    const a = attemptOf(this.band, lang);
    this.level = lv;
    this.st = cleanState(lv, a && Math.floor(a.n) === n ? a : null);
    try { this.st._pre = this.st.found.length; } catch { /* private log only */ }
    // Hints recorded in the stats store (2026-10-29) outlive this save: a wiped save never resets them.
    try {
      const h = wwHints(loadStats().games.wordweaver, lang)[n];
      if (h && h.c > this.st.hints) this.st.hints = h.c;
    } catch { /* no store: the save's count stands */ }
    this.order = shuffled(lv.l.length, null);
    this.finishing = false;
    this.view = isDone(lv, this.st) ? 'done' : 'play';
    // The last word of a level can be saved with the recorder never reached (the app closed): count it now.
    if (this.view === 'done') this._record();
    this._render();
  }

  _save() {
    if (!this.level) return false;
    const s = this.st;
    if (this.daily) return writeDailyAttempt(this.daily.key, { found: s.found, extra: s.extra, hints: s.hints, free: s.free || 0, revealed: s.revealed, sym: s.sym || [] });
    return writeAttempt(this.band, { v: SAVE_V, n: this.n, found: s.found, extra: s.extra, hints: s.hints, free: s.free || 0, revealed: s.revealed, sym: s.sym || [], recorded: s.recorded }, this.lang);
  }

  /** Count the level, once. The recorder runs FIRST (before any animation); the `recorded` flag is set only
   *  after it returned. A refusal is queued (PENDING_KEY) rather than lost. */
  _record() {
    if (this.st.recorded) return true;
    if (this.daily) {
      const a = dailyAttempt(this.daily.key);
      if (!a || !a.done) return false;
      if (!a.recorded && !recordDailyAttempt(this.daily.key, a, () => { const o = this._wwLog(); return { tried: o.tried, shuffles: o.shuffles, pre: o.pre, order: o.order, tu: o.tu, mount: o.secs }; })) return false;
      this.st.recorded = true;
      return true;
    }
    const info = { n: this.n, hints: this.st.hints, extra: this.st.extra.length, sym: this.st.sym.length, ...(this.lang === 'es' ? { lang: 'es' } : {}) };
    let res = null;
    try { res = withMode(() => ({ mode: 'ladder', lang: info.lang || 'en' }), wwBandOf(info.n), () => recordWordWeaver(info.n, { hints: info.hints, extra: info.extra, sym: info.sym, ...(info.lang ? { lang: info.lang } : {}) }), () => ({ log: () => this._wwLog() })); } catch (err) { console.error('[word-weaver] recordWordWeaver failed - level NOT recorded yet, queued', err); }
    if (!res) {
      console.error('[word-weaver] level not recorded (refused); queued to retry');
      const list = readPending();
      if (!list.some((e) => Math.floor(e.n) === info.n && (e.lang === 'es') === (info.lang === 'es'))) { list.push(info); writeJSON(PENDING_KEY, list, 'queued levels'); }
    }
    this.st.recorded = true;
    this._save();
    return !!res;
  }

  // --- the daily puzzle (2026-11-02, Matt: "Do 1") -------------------------------------------------
  // Today's shared puzzle in `lang` (word-weaver/js/daily.js: the day, the save, the clock; board.js: the board).
  // The same play screen; its own save (gamehub.wordweaver.daily.v1, never the ladder saves); no points.

  async _openDaily(lang = this.lang) {
    const seq = ++this.seq;
    this.wantDaily = true;
    const data = await loadDailyData(dataOf(lang));
    if (this.dead || seq !== this.seq) return;
    const now = today();
    const day = data ? dayNumber(data.epoch, now.date) : -1;
    const lv = dailyLevel(data, day);
    this._leaveDaily();
    if (lang !== this.lang) this._leaveLevel(lang);
    if (!lv) {
      this.level = null;
      this.view = data ? 'soon' : 'fail';
      this._render();
      return;
    }
    const key = now.key(lang);
    this.daily = { key, lang, day, date: dateOfDay(data.epoch, day) };
    let a = dailyAttempt(key);
    if (!a || !Number.isFinite(Number(a.t0))) { writeDailyAttempt(key, clockStart()); a = dailyAttempt(key) || {}; }
    this.level = lv;
    this.st = cleanState(lv, a);
    try { this.st._pre = this.st.found.length; } catch { /* private log only */ }
    this.st.recorded = a.recorded === true;
    // Hints recorded at tap time outlive this save (the hint-gap rule).
    try { const h = wwDailyHints(loadStats().games.wordweaver, key); if (h > this.st.hints) this.st.hints = h; } catch { /* the save's count stands */ }
    this.order = shuffled(lv.l.length, null);
    this.finishing = false;
    this.view = isDone(lv, this.st) ? 'done' : 'play';
    if (this.view === 'done' && !a.done) this._finishDaily();   // the last word saved, the app closed before the finish
    if (this.view === 'done') this._record();
    this._render();
    this._dailyRun();
    this._watchBoard();
    if (!a.done) this._startPost(key);
  }

  /** The board row's first post (its server time `o` is when this code first opened today's puzzle); a start on
   *  another phone of this code, earlier, becomes this phone's start too. */
  _startPost(key) {
    const a = dailyAttempt(key);
    const begin = a && a.ps ? Promise.resolve('started') : postDaily(key, null).then((r) => { if (r) writeDailyAttempt(key, { ps: 1 }); return r; });
    begin.then(() => readMyStart(key)).then((o) => {
      const b = dailyAttempt(key);
      if (o && b && !b.done && (!b.t0s || o < Number(b.t0))) writeDailyAttempt(key, { t0: o, t0s: true });
    }).catch(() => {});
  }

  /** The daily's clock runs while its puzzle is being played on screen. */
  _dailyRun() {
    if (!this.daily || this.view !== 'play' || this.dclk != null) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const key = this.daily.key, a = dailyAttempt(key);
    if (!a || a.done) return;
    const r = clockResume(a, (more) => {
      const b = dailyAttempt(key);
      if (b && !b.done) writeDailyAttempt(key, { ms: (Number(b.ms) || 0) + more });   // the server's top-up of the time away
    });
    writeDailyAttempt(key, r);
    this.dclk = perfNow();
  }
  /** ...and is put on hold (time on screen added, the moment it left stamped) when the puzzle leaves the screen. */
  _dailyHold() {
    if (!this.daily || this.dclk == null) return;
    const key = this.daily.key, a = dailyAttempt(key);
    if (a && !a.done) writeDailyAttempt(key, clockPause(a, this.dclk));
    this.dclk = null;
  }
  /** Leaving the daily (the setup screen, a ladder level, the other language). */
  _leaveDaily() {
    this._dailyHold();
    this._stopBoard();
    this.daily = null;
  }
  /** The last word is in: stop the clock, the solve time, then record (the caller) and post. */
  _finishDaily() {
    const key = this.daily.key;
    this._dailyHold();
    const a = dailyAttempt(key) || {};
    const sec = Math.round(clockSolve(a) / 1000);
    writeDailyAttempt(key, { done: 1, sec, away: null, found: this.st.found, extra: this.st.extra, hints: this.st.hints, free: this.st.free || 0, revealed: this.st.revealed, sym: this.st.sym || [] });
    this._record();
    const b = dailyAttempt(key);
    if (b && b.recorded) postDailyAttempt(key, b).then(() => this._paintBoard());
  }

  _watchBoard() {
    this._stopBoard();
    if (!this.daily) return;
    const key = this.daily.key;
    this.offBoard = watchDaily(key, (rows) => {
      if (!this.daily || this.daily.key !== key) return;
      this.board = rows;
      this._paintBoard();
    });
  }
  _stopBoard() {
    if (this.offBoard) { try { this.offBoard(); } catch { /* gone */ } }
    this.offBoard = null;
    this.board = [];
  }
  /** This phone's own row, from its own save (always shown, by its profile name). */
  _mineRow() {
    const a = this.daily ? dailyAttempt(this.daily.key) || {} : {};
    const p = (() => { try { return loadProfile() || {}; } catch { return {}; } })();
    const done = !!a.done;
    return { name: String(p.name || ''), emoji: String(p.emoji || ''), done, stars: done ? starsFor(this.st.hints) : 0, hints: done ? this.st.hints : 0, sec: done ? Math.max(0, Number(a.sec) || 0) : 0 };
  }
  _boardRows() {
    let me = '';
    try { me = myCode() || ''; } catch { me = ''; }
    return shownRows(this.board, this._mineRow(), me);
  }
  /** Board rows: place, emoji, name, stars (shapes), time. Built from the in-memory list; no code in the page. */
  _boardHTML(rows) {
    return rows.map((r) => `
      <li class="ww-br${r.me ? ' is-me' : ''}${r.done ? '' : ' is-open'}">
        <span class="ww-bp">${r.place || ''}</span>
        <span class="ww-be" aria-hidden="true">${esc(r.emoji || '')}</span>
        <span class="ww-bn">${esc(r.name || t('player'))}</span>
        <span class="ww-bs" role="img" aria-label="${r.done ? t('stars_aria', { n: r.stars }) : t('playing_aria')}">${starRow(r.stars, 'ww-sstar')}</span>
        <span class="ww-bt">${r.done ? fmtSec(r.sec) : '–'}</span>
      </li>`).join('');
  }
  _dateLabel() {
    try { return new Intl.DateTimeFormat(getLang() === 'es' ? 'es-ES' : 'en-US', { month: 'short', day: 'numeric' }).format(this.daily.date); } catch { return ''; }
  }
  /** The daily's done screen: its date, its stars, the board (the top rows and this phone's own), Back. */
  _dailyDoneHTML() {
    const stars = starsFor(this.st.hints);
    return `
      <div class="ww-done ww-done--daily">
        <div class="ww-dtop">
          <h2>${esc(this._dateLabel())}</h2>
          <div class="ww-stars" role="img" aria-label="${t('stars_aria', { n: stars })}">${starRow(stars)}</div>
        </div>
        <ol class="ww-board ww-board--done" aria-label="${t('board_aria')}">${this._boardHTML(this._doneRows())}</ol>
        <button type="button" class="ww-next" data-act="menu">${t('back_setup')}</button>
      </div>`;
  }
  /** At most 4 rows on the done screen: the top ones, and this phone's own row always among them. */
  _doneRows() {
    const rows = this._boardRows();
    if (rows.length <= 4) return rows;
    const mine = rows.findIndex((r) => r.me);
    return mine < 3 ? rows.slice(0, 4) : [...rows.slice(0, 3), rows[mine]];
  }
  _openBoard() {
    if (!this.daily) return;
    this._sheet(`
      <div class="gh-modal ww-dialog" role="dialog" aria-modal="true" aria-labelledby="ww-h">
        <button type="button" class="gh-modal__close" data-act="close" aria-label="${t('close_aria')}">&times;</button>
        <h2 class="gh-modal__title" id="ww-h"><span class="ww-h-star">${ICON_TROPHY}</span>${esc(this._dateLabel())}</h2>
        <ol class="ww-board ww-board--sheet" aria-label="${t('board_aria')}">${this._boardHTML(this._boardRows())}</ol>
      </div>`);
  }
  /** Repaint whichever board is on screen (the done screen's, the sheet's). */
  _paintBoard() {
    if (!this.root || !this.daily) return;
    const d = this.root.querySelector('.ww-board--done');
    if (d) d.innerHTML = this._boardHTML(this._doneRows());
    const s = this.root.querySelector('.ww-board--sheet');
    if (s) s.innerHTML = this._boardHTML(this._boardRows());
  }

  // --- rendering ----------------------------------------------------------------------------------

  _render() {
    if (!this.root) return;
    if (this.ro) { this.ro.disconnect(); this.ro = null; }
    this.drag = null;
    this.sel = [];
    this.tail = null;
    this.pillHold = null;
    this.picking = false;
    this.root.classList.remove('is-picking');
    const v = this.view, played = v === 'play' || v === 'done';
    this._backLabel(v !== 'setup');
    const modal = '<div class="gh-overlay ww-modal" hidden></div>';
    this.root.classList.toggle('is-setup', v === 'setup');
    // A sky per difficulty (Matt, 2026-11-02): dawn, sunset, dusk, night; the setup screen shows the one picked.
    // The daily puzzle (2026-11-02) keeps the mockup's sunset, whatever difficulty the setup screen has picked.
    this.root.dataset.sky = this.daily ? 'medium' : this.band;
    if (v === 'setup') {
      this.root.innerHTML = this._setupHTML() + modal;
      this._positionRoot();
      try { delete window.__wwTest; } catch { /* no window */ }
      return;
    }
    let cornerAdm = '';
    let top = `<button type="button" class="ww-lang ww-lang--top" data-act="lang" aria-label="${t('lang_aria')}">${this.lang === 'es' ? 'ES' : 'EN'}</button>`
      + `<button type="button" class="ww-help" data-act="help" aria-label="${t('help_aria')}">?</button>`;
    if (played) {
      const corner = this.daily
        ? `<button type="button" class="ww-help ww-trophy" data-act="board" aria-label="${t('board_aria')}">${ICON_TROPHY}</button>`
        : `<span class="ww-lvl" aria-label="${t('level_aria', { n: this.n })}">${this.n}</span>`;
      top += `<button type="button" class="ww-chip" data-act="extras" aria-label="">${ICON_STAR}<span class="ww-prog"></span></button>`
        + (admFix() ? '' : corner);
      if (admFix()) cornerAdm = corner;   // admin: the level number / trophy sit on the back arrow's row, so a short phone's top row is not squashed
    }
    let stage = '', lower = '';
    if (played) {
      stage = `<div class="ww-grid"></div>`;
      lower = v === 'play' ? this._playHTML() : this._doneHTML();
    } else if (v === 'soon') {
      stage = `<div class="ww-msg">${ICON_STAR}<b>${t('soon')}</b></div>`;
    } else if (v === 'bandDone') {
      stage = `<div class="ww-msg"><span class="ww-shapechip">${diffShapeSVG(TIER_NUM[this.band])}</span><b>${t('band_done', { name: t('tier_' + this.band) })}</b><button type="button" class="ww-next" data-act="menu">${t('back_setup')}</button></div>`;
    } else if (v === 'fail') {
      stage = `<div class="ww-msg"><b>${t('load_failed')}</b><button type="button" class="ww-next" data-act="retry"${this.wantDaily ? ' data-daily="1"' : ''}>${t('retry')}</button></div>`;
    }
    // The way back to the setup screen: TOP LEFT, on the row UNDER the Hub button, never beside it
    // (docs/BUILDING-A-GAME.md, Part 0; Gridlock's rule).
    const back = `<div class="ww-row2"><button type="button" class="ww-back" data-act="menu" aria-label="${t('menu_aria')}">${ICON_BACK}</button>${cornerAdm}</div>`;
    this.root.innerHTML = `<div class="ww-top">${top}</div>${back}<div class="ww-stage">${stage}</div>${lower ? `<div class="ww-lower">${lower}</div>` : ''}${modal}`;
    this._positionRoot();
    if (played) {
      this._buildGrid();
      if (v === 'play') this._paintWheel(false);
      this.ro = new ResizeObserver(() => this._layout());
      this.ro.observe(this.root.querySelector('.ww-stage'));
      this._layout();
      this._paintGrid();
      this._paintExtra(false);
      this._paintTools();
      this._installTestSeam();
    } else {
      try { delete window.__wwTest; } catch { /* no window */ }
    }
  }

  /** The setup screen. AS FEW WORDS AS POSSIBLE (root CLAUDE.md): the title, the player's points (a trophy: tap = the
   *  leaderboard, 2026-11-16), the four
   *  difficulties (shape + name), Play with the level number, How to play. Nothing else. */
  _setupHTML() {
    const band = this.band, total = this.count == null ? Infinity : this.count;
    const nx = bandNext(band, total, this.lang);
    let pts = 0, bal = 0;
    try { pts = wwPoints(loadStats().games.wordweaver); } catch { pts = 0; }
    try { bal = wwBalance(loadStats().games.wordweaver, pendingBonuses(null)); } catch { bal = 0; }
    const segs = WW_TIERS.map((k) => `
      <button type="button" class="ww-seg${k === band ? ' is-selected' : ''}" data-act="band" data-band="${k}" role="radio" aria-checked="${k === band}">
        ${diffShapeSVG(TIER_NUM[k])}<b>${t('tier_' + k)}</b>${k === band ? '<span class="ww-check" aria-hidden="true">&#10003;</span>' : ''}
      </button>`).join('');
    const play = nx.finished
      ? `<button type="button" class="ww-next ww-play" disabled>${t('band_done', { name: t('tier_' + band) })}</button>`
      : nx.n > total
        ? `<button type="button" class="ww-next ww-play" disabled>${t('soon')}</button>`
        : `<button type="button" class="ww-next ww-play" data-act="play">${t('play_n', { n: nx.n })}</button>`;
    return `
      <div class="ww-setup">
        <div class="ww-head">
          <h1>${t('title')}</h1>
          <p class="ww-pts"><button type="button" class="ww-ptsbtn" data-act="lb" aria-label="${t('lb_aria', { n: pts })}">${ICON_TROPHY}<b>${pts}</b> ${t('pts_word')}</button><span class="ww-bal" role="img" aria-label="${t('balance_aria', { n: bal })}">${ICON_STAR}<b>${bal}</b></span></p>
          <button type="button" class="ww-lang" data-act="lang" aria-label="${t('lang_aria')}">${this.lang === 'es' ? 'ES' : 'EN'}</button>
        </div>
        ${this._dailyButtonHTML()}
        <div class="ww-segs" role="radiogroup" aria-label="${t('diff_aria')}">${segs}</div>
        ${play}
        <button type="button" class="ww-link" data-act="help">${t('how_title')}</button>
      </div>`;
  }

  /** The Word Weaver leaderboard, from the setup screen's points (Matt, 2026-11-16: "i should be able to access the
   *  leaderboard from the word weaver setup screen"). Gridlock's way: the hub's overlay, opened on this game. */
  async _openLeaderboard() {
    try {
      const m = await import('../../js/leaderboard-ui.js');
      await m.openLeaderboard({ game: 'wordweaver' });
    } catch (err) { console.error('[word-weaver] leaderboard', err); }
  }

  /** The setup screen's ONE Daily button (2026-11-02): today's shared puzzle; a check once this phone finished it. */
  _dailyButtonHTML() {
    const done = dailyDone(today().key(this.lang));
    return `<button type="button" class="ww-daily${done ? ' is-done' : ''}" data-act="daily" aria-label="${t(done ? 'daily_done_aria' : 'daily_aria')}">`
      + `${ICON_CAL}<b>${t('daily')}</b>${done ? '<span class="ww-dcheck" aria-hidden="true">&#10003;</span>' : ''}</button>`;
  }

  _playHTML() {
    const L = this.level.l;
    this.pos = this._slots();
    let ltrs = '';
    for (let i = 0; i < L.length; i++) {
      ltrs += `<g class="ww-ltr" data-i="${i}"><circle class="ww-lc" r="${LETTER_R}"/><text class="ww-lt" dy=".36em">${esc(L[i])}</text></g>`;
    }
    return `
      <div class="ww-pillrow"><div class="ww-pillwrap"><div class="ww-pill" role="status" aria-live="polite"></div>`
        + `<button type="button" class="ww-erase" data-act="erase" aria-label="${t('erase_aria')}" hidden>${ICON_ERASE}</button></div></div>
      <div class="ww-dock">
        <button type="button" class="ww-side ww-l" data-act="shuffle" aria-label="${t('shuffle_aria')}">${ICON_SHUFFLE}</button>
        <div class="ww-wheelbox">
          <svg class="ww-wheel" viewBox="-120 -120 240 240" role="group" aria-label="${t('wheel_aria')}">
            <circle class="ww-disc" r="${DISC_R}"/>
            <polyline class="ww-trail" points=""/>
            ${ltrs}
            <g class="ww-go" aria-hidden="true"><circle r="${GO_R}"/><path d="M-7.5 .5l5 5 10-11"/></g>
          </svg>
        </div>
        <button type="button" class="ww-side ww-r" data-act="hint" aria-label="${t('hint_aria')}">${ICON_BULB}</button>
      </div>`;
  }

  _doneHTML() {
    if (this.daily) return this._dailyDoneHTML();
    const stars = starsFor(this.st.hints);
    const row = [0, 1, 2].map((k) => `<svg viewBox="0 0 24 24" class="ww-star${k < stars ? ' is-on' : ''}" aria-hidden="true"><path d="${STAR_D}"/></svg>`).join('');
    return `
      <div class="ww-done">
        <h2>${t('level_n', { n: this.n })}</h2>
        <div class="ww-stars" role="img" aria-label="${t('stars_aria', { n: stars })}">${row}</div>
        <div class="ww-donechips">
          <button type="button" class="ww-bonus" data-act="extras" aria-label="${t('extra_aria', { n: this.st.extra.length })}">${ICON_STAR}<b>${this.st.extra.length}</b></button>
          <span class="ww-bonus ww-sqchip" role="img" aria-label="${t('squares_aria', { n: this.st.sym.length, of: bonusCells(this.level).length })}">${ICON_SQUARE}<b>${this.st.sym.length}/${bonusCells(this.level).length}</b></span>
        </div>
        <button type="button" class="ww-next" data-act="next">${t('next')}</button>
      </div>`;
  }

  /** Where each wheel letter (by index) sits, in wheel units, for the current order. */
  _slots() {
    const n = this.order.length, pos = [];
    this.order.forEach((idx, j) => {
      const a = -Math.PI / 2 + (j * 2 * Math.PI) / n;
      pos[idx] = [Math.round(Math.cos(a) * RING * 10) / 10, Math.round(Math.sin(a) * RING * 10) / 10];
    });
    return pos;
  }

  _buildGrid() {
    const grid = this.root.querySelector('.ww-grid');
    this.cells = new Map();
    const lv = this.level;
    this.bonus = bonusCells(lv);
    // Only the box the words really fill is drawn and centred (the data's declared grid may be larger).
    let r0 = 99, c0 = 99, r1 = 0, c1 = 0;
    for (const e of lv.w) for (const q of cellsOf(e)) { r0 = Math.min(r0, q.r); c0 = Math.min(c0, q.c); r1 = Math.max(r1, q.r); c1 = Math.max(c1, q.c); }
    this.box = [r1 - r0 + 1, c1 - c0 + 1];
    grid.style.setProperty('--ww-cols', this.box[1]);
    grid.style.setProperty('--ww-rows', this.box[0]);
    for (const e of lv.w) {
      for (const q of cellsOf(e)) {
        const k = q.r + ',' + q.c;
        if (this.cells.has(k)) continue;
        const el = document.createElement('div');
        el.className = 'ww-c is-e';
        el.dataset.k = k;
        el.dataset.ch = q.ch;
        if (this.bonus.includes(k)) el.dataset.b = '1';
        el.style.gridRow = String(q.r - r0 + 1);
        el.style.gridColumn = String(q.c - c0 + 1);
        grid.appendChild(el);
        this.cells.set(k, el);
      }
    }
  }

  /** The grid, from the state: a cell of a found word is a tile, a revealed cell a faded tile, the rest a slot. */
  _paintGrid() {
    if (!this.level) return;
    const fc = foundCells(this.level, this.st), rv = new Set(this.st.revealed);
    for (const [k, el] of this.cells) {
      const s = fc.has(k) ? 'f' : rv.has(k) ? 'h' : 'e';
      // An empty bonus square shows its star (2026-11-02); once filled it shows the letter like any other.
      const star = s === 'e' && el.dataset.b === '1';
      const key = s + (star ? '*' : '');
      if (el.dataset.s !== key) {
        el.dataset.s = key;
        el.className = 'ww-c is-' + s + (star ? ' is-bonus' : '');
        if (star) el.innerHTML = ICON_STAR; else el.textContent = s === 'e' ? '' : el.dataset.ch;
      }
    }
  }

  /** The BONUS COUNTER (Matt, 2026-11-02: "a bonus counter on the game play screen"): the star chip shows how far
   *  to the next free hint, "N/10" (bonus words + bonus squares). Tap: this level's bonus words. */
  /** This level's bonuses that the stats store does not hold yet. Once the level is recorded they are IN the store
   *  (ww.x / ww.b), so they count as 0 here: counting them again made the counter jump on the done screen and drop
   *  back at the next level (Matt, 2026-11-02: "I got up to 3 then it went back to one"). */
  _pendingBonuses() {
    const cur = !this.level || !this.st ? null : this.daily ? { daily: this.daily.key, st: this.st } : { band: this.band, lang: this.lang, st: this.st };
    return pendingBonuses(cur);
  }

  /** The star chip = the BONUS STAR BALANCE (2026-11-02: bonus stars are spent on hints): collected - spent. */
  _paintExtra(bump) {
    const chip = this.root.querySelector('.ww-chip');
    if (!chip) return;
    const n = this._balance();
    const p = chip.querySelector('.ww-prog');
    if (p) p.textContent = String(n);
    chip.style.setProperty('--ww-fill', '0');
    chip.setAttribute('aria-label', t('balance_aria', { n }));
    if (bump) this._anim(chip, bump);
  }

  /** Bonus stars to spend now (lifetime collected + this level's not yet recorded, minus spent). */
  _balance() {
    const pending = this._pendingBonuses();
    try { return wwBalance(loadStats().games.wordweaver, pending); } catch { return 0; }
  }

  _paintTools(bumpFree) {
    const hint = this.root.querySelector('[data-act="hint"]');
    if (!hint) return;
    hint.disabled = this.finishing || !hintCell(this.level, this.st);
    hint.setAttribute('aria-label', t('hint_aria'));
    // A hint the balance can now buy: the bulb pops when a bonus lands (the old free-hint badge is gone, 2026-11-02).
    const can = this._balance() >= WW_PRICE.l;
    if (bumpFree && can && !this._couldBuy) this._anim(hint, 'is-bump');
    this._couldBuy = can;
    if (this.picking && (hint.disabled || !emptyCells(this.level, this.st).length)) this._endPick();
  }

  /** Restart a CSS animation class on an element (the class is removed when it ends). */
  _anim(el, cls) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    const off = () => { el.classList.remove(cls); el.removeEventListener('animationend', off); };
    el.addEventListener('animationend', off);
  }

  // --- layout -------------------------------------------------------------------------------------

  /** Size the wheel, then the grid to the room above it (measured, never guessed). The wheel is as big as
   *  the width and height allow (its letters stay well over 44px); a big grid takes some of that back, down
   *  to 184px (a letter's touch area is still 47px), before its cells get small. */
  _layout() {
    if (!this.root || !this.level || (this.view !== 'play' && this.view !== 'done')) return;
    const stage = this.root.querySelector('.ww-stage');
    const grid = this.root.querySelector('.ww-grid');
    if (!stage || !grid) return;
    const W = this.root.clientWidth, H = this.root.clientHeight;
    if (!W || !H) return;
    // THE WHEEL COMES FIRST (Matt, 2026-10-30: "The circle and the letters are important"): Wordscapes' size, measured
    // from Matt's screenshots on a 402px iPhone: 72% of the width (290px), letters ~45px tall. It NEVER shrinks for the
    // grid; the grid gets what is left.
    const wheel = Math.floor(Math.max(150, Math.min(290, W * 0.72, H * 0.42)));
    const [rows, cols] = this.box || this.level.g;
    const gap = cols >= 8 || rows >= 8 ? 3 : 4;
    const fit = (wpx) => {
      this.root.style.setProperty('--ww-wheel', wpx + 'px');
      const cs = getComputedStyle(stage);
      const sw = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const sh = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      return Math.floor(Math.min((sw - gap * (cols - 1)) / cols, (sh - gap * (rows - 1)) / rows, 64));
    };
    let cell = fit(wheel);
    cell = Math.max(18, cell);
    this.cell = cell;
    if (admFix()) this._toastTop();
    grid.style.setProperty('--ww-cell', cell + 'px');
    grid.style.setProperty('--ww-gap', gap + 'px');
    grid.style.setProperty('--ww-fs', Math.round(cell * 0.72) + 'px');   // 0.58 until 2026-10-29 (Matt: bigger letters)
  }

  /** Admin devices only: the "+N pts" pill (js/points-toast.js, `--gh-ptsgain-top`) floats on the back arrow's row, where no
   *  grid letter is, instead of its default place over the grid's top rows. Removed in destroy(). */
  _toastTop() {
    try {
      const b = this.root && this.root.querySelector('.ww-back');
      const r = b && b.getBoundingClientRect();
      if (r && r.height) { document.documentElement.style.setProperty('--gh-ptsgain-top', Math.round(r.top + 3) + 'px'); this._ptsSet = true; }
    } catch { /* no DOM */ }
  }

  // --- the wheel ----------------------------------------------------------------------------------

  _paintWheel(animate) {
    const svg = this.root && this.root.querySelector('.ww-wheel');
    if (!svg) return;
    this.pos = this._slots();
    svg.classList.toggle('is-still', !animate);
    for (const g of svg.querySelectorAll('.ww-ltr')) {
      const i = +g.dataset.i, p = this.pos[i];
      g.style.transform = `translate(${p[0]}px, ${p[1]}px)`;
      g.classList.toggle('is-on', this.sel.includes(i));
    }
    const pts = this.sel.map((i) => this.pos[i].join(','));
    if (this.tail && this.sel.length) pts.push(this.tail.join(','));
    const trail = svg.querySelector('.ww-trail');
    trail.setAttribute('points', pts.join(' '));
    trail.classList.toggle('is-on', this.sel.length > 0);
    const go = svg.querySelector('.ww-go');
    if (go) go.classList.toggle('is-on', !this.drag && this.sel.length >= GO_MIN);
    this._paintPill();
  }

  _selWord() { return this.sel.map((i) => this.level.l[i]).join(''); }

  /** The pill above the wheel: the word being spelled now, or for a moment the word just tried. */
  _paintPill() {
    const pill = this.root && this.root.querySelector('.ww-pill');
    if (!pill) return;
    // The delete button shows while letters are picked, except mid-swipe (lifting enters the word anyway).
    const er = this.root.querySelector('.ww-erase');
    if (er) er.hidden = !this.sel.length || !!(this.drag && this.drag.moved);
    if (this.sel.length) {
      if (this.pillTimer) { this._cancel(this.pillTimer); this.pillTimer = 0; }
      this.pillHold = null;
      pill.className = 'ww-pill is-on';
      pill.textContent = this._selWord();
    } else if (!this.pillHold) {
      pill.className = 'ww-pill';
      pill.textContent = '';
    }
  }
  _showPill(word, kind, ms) {
    const pill = this.root && this.root.querySelector('.ww-pill');
    if (!pill) return;
    if (this.pillTimer) this._cancel(this.pillTimer);
    this.pillHold = { word, kind };
    pill.className = 'ww-pill is-on' + (kind === 'bonus' ? ' is-bonus' : '');
    if (kind === 'bonus') pill.innerHTML = `<span class="ww-bonustag">${esc(t('bonus_word'))}</span>${ICON_STAR}<span>${esc(word)}</span>`;   // "Bonus word!" (Matt, 2026-10-30: "say bonus word tho")
    else pill.textContent = word;
    if (kind === 'bad') this._anim(pill, 'is-shake');
    if (kind === 'bonus') this._anim(pill, 'is-pop');
    this.pillTimer = this._later(() => { this.pillTimer = 0; this.pillHold = null; if (!this.sel.length) this._paintPill(); }, ms);
  }

  /** PRIVATE play log only (admin play log `x`, never saved): every word tried with what it did, in order. */
  _wwNote(W, kind) {
    try {
      const st = this.st; if (!st) return;
      if (!st._t0) st._t0 = Date.now();
      if (!st._wl) st._wl = [];
      // ms since the level opened (2026-11-25, the log's `tu: 'ms'`; seconds before). A hint or bought letter is ':h:<ms>'.
      if (st._wl.length < 600) st._wl.push(W + ':' + String(kind).charAt(0) + (kind === 'extraFound' ? 'f' : '') + ':' + Math.max(0, Date.now() - st._t0));
    } catch { /* private log only */ }
  }
  _wwLog() {
    const st = this.st;
    return { n: this.n, lang: this.lang, level: this.level && this.level.id != null ? this.level.id : this.n, found: st.found, extra: st.extra, sym: st.sym, revealed: st.revealed, hints: st.hints | 0, free: st.free | 0,
      tried: st._wl || [], shuffles: st._sh | 0, secs: st._t0 ? Math.round((Date.now() - st._t0) / 1000) : null,
      // 2026-11-25: words already found when this screen opened the level (a resumed level), the level's own word order,
      // and the times in ms (js/trip-wires/wordweaver.js).
      pre: Number.isFinite(st._pre) ? st._pre : null, order: this.level && Array.isArray(this.level.w) ? this.level.w.map((w) => w[0]) : null, tu: 'ms' };
  }
  _shuffle() {
    try { if (this.st) this.st._sh = (this.st._sh | 0) + 1; } catch { /* private log only */ }
    if (this.view !== 'play' || this.drag || this.finishing) return;
    this.sel = [];
    this.tail = null;
    this.order = shuffled(this.level.l.length, this.order);
    this._paintWheel(!reduceMotion());
  }

  /** The wheel letter under a point (client coordinates), or -1. */
  _letterAt(x, y) {
    const svg = this.root.querySelector('.ww-wheel');
    if (!svg) return -1;
    const r = svg.getBoundingClientRect();
    if (!r.width) return -1;
    const ux = ((x - r.left) / r.width) * 240 - 120, uy = ((y - r.top) / r.height) * 240 - 120;
    this._lastPt = [ux, uy];
    let best = -1, bd = HIT_R * HIT_R;
    this.pos.forEach((p, i) => {
      const d = (p[0] - ux) ** 2 + (p[1] - uy) ** 2;
      if (d <= bd) { bd = d; best = i; }
    });
    return best;
  }

  /** SWIPE or TAP (2026-10-29). A touch that slides onto a second letter is a swipe: lift enters the word. A touch
   *  that stays on one letter is a tap: it adds that letter and nothing is entered; tapping a picked letter takes it
   *  and every letter after it back off; the centre check (shown while letters are picked) enters the word. Taps and
   *  a swipe join: letters tapped first stay, the swipe carries on from them.
   *  ERASING (2026-11-23, King of Games' bug report: "can't erase"): a tap on a picked letter that was NOT the last
   *  one used to count as a swipe (its finger wobble "moved" off the last letter) and entered the word instead of
   *  erasing. A touch is a swipe only once it reaches a letter OTHER than the one it started on. */
  _pointerDown(ev) {
    if (this.view !== 'play' || this.finishing || this.drag) return;
    if (ev.button != null && ev.button !== 0) return;
    const svg = ev.target.closest && ev.target.closest('.ww-wheel');
    if (!svg || !this.root.contains(svg)) return;
    const hit = this._letterAt(ev.clientX, ev.clientY);
    const picked = this.sel.slice();             // tapped (or typed) before this touch
    if (hit < 0 && picked.length >= GO_MIN && Math.hypot(this._lastPt[0], this._lastPt[1]) <= GO_HIT) {
      ev.preventDefault();
      this._submitSel();
      return;
    }
    // `cut` = where the touched letter sits among the picked ones (-1: not picked); a tap there erases from it on.
    this.drag = { id: ev.pointerId, svg, moved: false, start: hit, cut: hit >= 0 ? picked.indexOf(hit) : -1 };
    try { svg.setPointerCapture(ev.pointerId); } catch { /* capture is a nicety */ }
    if (hit >= 0 && !this.sel.includes(hit)) this.sel.push(hit);
    this.tail = null;
    this._paintWheel(false);
    ev.preventDefault();
  }
  _pointerMove(ev) {
    const d = this.drag;
    if (!d || ev.pointerId !== d.id) return;
    const hit = this._letterAt(ev.clientX, ev.clientY);
    // (A touch that starts between letters and slides onto the last picked one is still a tap, as before.)
    if (hit >= 0 && (d.moved || (hit !== d.start && !(d.start < 0 && hit === this.sel[this.sel.length - 1])))) {
      if (!d.moved) {
        d.moved = true;                                  // onto another letter: a swipe
        // A swipe that starts on an earlier picked letter carries on from THAT letter.
        if (d.cut >= 0) this.sel = this.sel.slice(0, d.cut + 1);
      }
      const n = this.sel.length;
      if (n >= 2 && hit === this.sel[n - 2]) this.sel.pop();          // slid back onto the previous letter: un-select
      else if (!this.sel.includes(hit)) this.sel.push(hit);
    }
    const [ux, uy] = this._lastPt;
    const len = Math.hypot(ux, uy) || 1, k = Math.min(1, DISC_R / len);
    this.tail = [Math.round(ux * k * 10) / 10, Math.round(uy * k * 10) / 10];
    this._paintWheel(false);
  }
  _pointerUp(ev) {
    const d = this.drag;
    if (!d || ev.pointerId !== d.id) return;
    this.drag = null;
    try { d.svg.releasePointerCapture(ev.pointerId); } catch { /* fine */ }
    this.tail = null;
    if (ev.type !== 'pointerup') { this.sel = []; this._paintWheel(false); return; }
    if (d.moved) { this._submitSel(); return; }
    // A tap: a new letter stays picked; a picked letter tapped again comes back off, with every letter after it.
    if (d.cut >= 0) this.sel = this.sel.slice(0, d.cut);
    this._paintWheel(false);
  }

  /** The delete button beside the word (2026-11-23, King of Games: "Delete button doesn't work"; there was none):
   *  takes the last picked letter off. */
  _erase() {
    if (this.view !== 'play' || this.finishing || this.drag || !this.sel.length) return;
    this.sel.pop();
    this.tail = null;
    this._paintWheel(false);
  }

  _submitSel() {
    const word = this._selWord();
    this.sel = [];
    this.tail = null;
    this.pillHold = null;
    this._paintWheel(false);
    if (word) this._resolve(word);
  }

  // --- a word -------------------------------------------------------------------------------------

  /** Judge a word and show what it did. Returns the engine's kind. */
  _resolve(word) {
    if (this.view !== 'play' || !this.level || this.finishing) return 'bad';
    const W = String(word).toUpperCase();
    const before = foundCells(this.level, this.st);
    const res = applyWord(this.level, this.st, W);
    this._wwNote(W, res.kind);
    for (const c of res.also || []) this._wwNote(c, 'covered');   // filled by its crossings: found without a swipe
    switch (res.kind) {
      case 'grid': {
        this._save();
        const fresh = cellsOf(res.word).map((q) => q.r + ',' + q.c).filter((k) => !before.has(k));
        // A bonus square filled by this word (not one a hint already showed) earns a bonus (2026-11-02).
        const won = fresh.filter((k) => this.bonus.includes(k) && !this.st.revealed.includes(k) && !this.st.sym.includes(k));
        if (won.length) { this.st.sym.push(...won); this._save(); }
        this._paintGrid();
        this._showPill(W, 'ok', 450);
        this._fly(fresh);
        for (const k of won) this._flyStar(() => { this._paintExtra('is-bump'); this._paintTools(true); }, this.cells.get(k));
        if (isDone(this.level, this.st)) this._complete(); else this._paintTools();
        break;
      }
      case 'found':
        for (const q of cellsOf(res.word)) this._anim(this.cells.get(q.r + ',' + q.c), 'is-flash');
        this._showPill(W, 'ok', 450);
        break;
      case 'extra':
        // A bonus word is made OBVIOUS (Matt, 2026-10-30): the pill turns gold with a star, a star flies from it
        // to the extra-words chip, and the chip pops (gold) as its count goes up.
        this._save();
        this._showPill(W, 'bonus', 1100);
        this._flyStar(() => { this._paintExtra('is-bump'); this._paintTools(true); });
        break;
      case 'extraFound':
        this._paintExtra('is-wiggle');
        this._showPill(W, 'ok', 450);
        break;
      case 'bad':
        this._showPill(W, 'bad', 520);
        break;
      default:
        this.pillHold = null;
        this._paintPill();
    }
    return res.kind;
  }

  /** A star flies from the pill to the extra-words chip (a bonus word); `then` runs as it lands (at once
   *  with reduced motion or nothing to fly between). */
  _flyStar(then, fromEl) {
    const pill = fromEl || this.root.querySelector('.ww-pill'), chip = this.root.querySelector('.ww-chip');
    if (reduceMotion() || !pill || !chip || !this.root.animate) { then(); return; }
    const rr = this.root.getBoundingClientRect(), pr = pill.getBoundingClientRect(), cr = chip.getBoundingClientRect();
    const star = document.createElement('div');
    star.className = 'ww-flystar';
    star.innerHTML = ICON_STAR;
    const x0 = pr.left + pr.width / 2 - rr.left, y0 = pr.top + pr.height / 2 - rr.top;
    const x1 = cr.left + cr.width / 2 - rr.left, y1 = cr.top + cr.height / 2 - rr.top;
    star.style.left = x0 + 'px';
    star.style.top = y0 + 'px';
    this.root.appendChild(star);
    const a = star.animate([
      { transform: 'translate(-50%, -50%) scale(.6)', opacity: 0 },
      { transform: 'translate(-50%, -50%) scale(1.5)', opacity: 1, offset: 0.2 },
      { transform: `translate(calc(-50% + ${x1 - x0}px), calc(-50% + ${y1 - y0}px)) scale(.7)`, opacity: 1 },
    ], { duration: 650, easing: 'cubic-bezier(.4,.1,.3,1)' });
    let done = false;
    const land = () => { if (done) return; done = true; star.remove(); if (!this.dead) then(); };
    a.onfinish = a.oncancel = land;
    this._later(land, 900);   // never leave the count un-bumped
  }

  /** The new letters of a word fly from the pill into their cells. */
  _fly(keys) {
    if (reduceMotion() || !keys.length) return;
    const pill = this.root.querySelector('.ww-pill');
    if (!pill) return;
    const pr = pill.getBoundingClientRect();
    const px = pr.left + pr.width / 2, py = pr.top + pr.height / 2;
    keys.forEach((k, i) => {
      const el = this.cells.get(k);
      if (!el || !el.animate) return;
      const r = el.getBoundingClientRect();
      const dx = px - (r.left + r.width / 2), dy = py - (r.top + r.height / 2);
      el.style.zIndex = '5';
      const a = el.animate([
        { transform: `translate(${dx}px, ${dy}px) scale(.55)`, opacity: 0 },
        { transform: 'translate(0, 0) scale(1.12)', opacity: 1, offset: 0.78 },
        { transform: 'none', opacity: 1 },
      ], { duration: 420, delay: i * 55, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'backwards' });
      a.onfinish = a.oncancel = () => { el.style.zIndex = ''; };
    });
  }

  // --- hints (2026-11-02, Matt: "You should have to spend bonus stars to buy hints") ----------------------------------
  // The bulb opens the hint sheet: a LETTER (40), a SQUARE the player picks (60), a WORD (120), bought with bonus
  // stars (js/word-weaver-points.js WW_PRICE) and never lowering the level's stars; or the plain letter, which costs
  // a level star (0 hints 3, 1 hint 2, 2+ 1). Broke = play on for more bonus stars, or take the plain one.

  _hint() {
    if (this.view !== 'play' || this.finishing || !hintCell(this.level, this.st)) return;
    this._endPick();
    this._openShop();
  }

  _openShop() {
    const bal = this._balance();
    const has = { l: !!hintCell(this.level, this.st), q: emptyCells(this.level, this.st).length > 0, w: hintWordCells(this.level, this.st).length > 0 };
    const tiles = (cls) => `<span class="ww-sic" aria-hidden="true">${cls.map((c) => `<i class="${c}"></i>`).join('')}</span>`;
    const icon = { l: tiles(['is-f', '', '']), q: tiles(['', 'is-t', '']), w: tiles(['is-f', 'is-f', 'is-f']) };
    const row = (k) => {
      const ok = has[k] && bal >= WW_PRICE[k];
      return `<button type="button" class="ww-srow" data-act="buy" data-kind="${k}"${ok ? '' : ' disabled'} aria-label="${t('buy_aria', { what: t('buy_' + k), n: WW_PRICE[k] })}">`
        + `${icon[k]}<b class="ww-snm">${t('buy_' + k)}</b><span class="ww-scost">${ICON_STAR}<b>${WW_PRICE[k]}</b></span></button>`;
    };
    const after = starsFor(this.st.hints + 1);
    this._sheet(`
      <div class="gh-modal ww-dialog ww-shop" role="dialog" aria-modal="true" aria-labelledby="ww-h">
        <button type="button" class="gh-modal__close" data-act="close" aria-label="${t('close_aria')}">&times;</button>
        <h2 class="gh-modal__title" id="ww-h"><span class="ww-h-star">${ICON_STAR}</span>${bal}</h2>
        ${row('l')}${row('q')}${row('w')}
        <div class="ww-ssep" aria-hidden="true"></div>
        <button type="button" class="ww-srow" data-act="plain" aria-label="${t('plain_aria', { n: after })}">`
          + `<span class="ww-sic ww-sbulb" aria-hidden="true">${ICON_BULB}</span><b class="ww-snm">${t('buy_l')}</b>`
          + `<span class="ww-scost ww-srate" aria-hidden="true">${starRow(after, 'ww-sstar')}</span></button>
      </div>`);
    const m = this.root.querySelector('.ww-modal');
    if (m) m.classList.add('is-shop');
  }

  /** Buy a hint of `kind` ('l' letter, 'q' square, 'w' word); a square needs `cell` ('r,c'), else it starts picking. */
  _buy(kind, cell) {
    if (this.view !== 'play' || this.finishing || !this.level) return false;
    const cost = WW_PRICE[kind];
    if (!cost || this._balance() < cost) return false;
    let keys;
    if (kind === 'l') { const c = hintCell(this.level, this.st); keys = c ? [c.r + ',' + c.c] : []; }
    else if (kind === 'w') keys = hintWordCells(this.level, this.st);
    else {
      if (!cell) { this._closeModal(); this._startPick(); return false; }
      keys = emptyCells(this.level, this.st).includes(cell) ? [cell] : [];
    }
    if (!keys.length) return false;
    // Paid FIRST, in the synced stats store (THE LAW: the spend is never lost); a refused write reveals nothing.
    let ok = null;
    const where = this.daily ? this.daily.key : (this.lang === 'es' ? 'es-' : 'en-') + 'L' + this.n;
    try { ok = recordWordWeaverBuy(kind, cost, where); } catch (err) { console.error('[word-weaver] hint NOT bought (not recorded)', err); }
    if (!ok) { console.error('[word-weaver] hint NOT bought (the spend was not recorded)'); return false; }
    this._closeModal();
    this._endPick();
    this._reveal(keys, false);
    this._paintExtra('is-wiggle');
    return true;
  }

  /** The plain hint: one letter that costs a level star (a hint, recorded at once: the hint-gap rule). */
  _plainHint() {
    if (this.view !== 'play' || this.finishing) return;
    const c = hintCell(this.level, this.st);
    if (!c) return;
    this._closeModal();
    this._endPick();
    this._reveal([c.r + ',' + c.c], true);
  }

  /** Show `keys`: a paid hint counts one hint (stars); a bought reveal counts in `free` (costs no star). */
  _reveal(keys, paid) {
    this._wwNote('', 'hint');   // private log only: a recorder runs here (the touch log starts again)
    for (const k of keys) if (!this.st.revealed.includes(k)) this.st.revealed.push(k);
    if (!paid) this.st.free = (this.st.free || 0) + keys.length;
    else {
      this.st.hints += 1;
      // Recorded at once in the synced stats store, not only in this save (Matt, 2026-10-29: "Close the hint gap").
      try {
        // A daily's hints are keyed by its day, never by a ladder level number (2026-11-02).
        const ok = this.daily ? recordWordWeaverDailyHint(this.daily.key, this.st.hints) : recordWordWeaverHint(this.n, this.st.hints, this.lang === 'es' ? 'es' : undefined);
        if (!ok) console.error('[word-weaver] hint NOT recorded in the stats store', this.daily ? this.daily.key : this.n);
      } catch (err) { console.error('[word-weaver] hint NOT recorded in the stats store', err); }
    }
    // A word whose every letter is now showing counts as found, as in Wordscapes (no swipe needed).
    for (const c of claimCovered(this.level, this.st)) this._wwNote(c, 'covered');
    this._save();
    this._paintGrid();
    for (const k of keys) this._anim(this.cells.get(k), 'is-flash');
    this._paintTools();
    if (isDone(this.level, this.st)) this._complete();
  }

  /** Pick-a-square: every empty square glows; the next one tapped is bought and revealed. ✕ backs out, free. */
  _startPick() {
    if (this.view !== 'play' || !this.root) return;
    this.picking = true;
    this.root.classList.add('is-picking');
    let bar = this.root.querySelector('.ww-pickbar');
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'ww-pickbar';
      bar.setAttribute('role', 'status');
      (this.root.querySelector('.ww-pillrow') || this.root).appendChild(bar);
    }
    bar.innerHTML = `${ICON_STAR}<b>${t('pick_square')}</b><button type="button" class="ww-pickx" data-act="pickx" aria-label="${t('close_aria')}">&times;</button>`;
  }
  _endPick() {
    this.picking = false;
    if (!this.root) return;
    this.root.classList.remove('is-picking');
    const bar = this.root.querySelector('.ww-pickbar');
    if (bar) bar.remove();
  }

  /** The last word is in: count the level FIRST, then let the letters land and show the done screen. */
  _complete() {
    this.finishing = true;
    if (this.daily) this._finishDaily();
    this._record();
    this._paintTools();
    this._later(() => { this.finishing = false; this.view = 'done'; this._render(); }, reduceMotion() ? 150 : 800);
  }

  /** The next level of the same difficulty; the band's last one leads to "<Band> done". */
  _next() {
    if (this.view !== 'done') return;
    if (this.daily) { this._toSetup(); return; }
    this._record();
    const band = this.band;
    // The finished level's words and hints live in the stats store now (the recorder ran first); the attempt is spent.
    if (!writeAttempt(band, null, this.lang)) console.error('[word-weaver] the finished attempt was not cleared; the next level still opens');
    const nx = bandNext(band, this.count == null ? Infinity : this.count, this.lang);
    if (nx.finished) { this.seq++; this.view = 'bandDone'; this._render(); return; }
    this._open(nx.n);
  }

  /** The setup screen's Play: the picked difficulty's attempt in progress, else its next level. */
  _play() {
    const nx = bandNext(this.band, this.count == null ? Infinity : this.count, this.lang);
    if (nx.finished) return;
    saveBand(this.band);
    this._open(nx.n);
  }

  _toSetup() {
    this.seq++;                                    // an open still loading must not land on the setup screen
    for (const id of this.timers) clearTimeout(id);
    this.timers = [];
    this.drag = null;
    this.finishing = false;
    this.pillTimer = 0;
    this._closeModal();
    this._leaveDaily();
    this.view = 'setup';
    this._render();
  }

  // --- input --------------------------------------------------------------------------------------

  _handleClick(ev) {
    const btn = ev.target.closest('[data-act]');
    if (ev.target.classList && ev.target.classList.contains('ww-modal') && !ev.target.hidden) { this._closeModal(); return; }
    // Pick-a-square (2026-11-02): the square tapped is the one bought.
    if (this.picking && !btn) {
      const cell = ev.target.closest && ev.target.closest('.ww-c');
      if (cell && this.root.contains(cell) && cell.dataset.k) this._buy('q', cell.dataset.k);
      return;
    }
    if (!btn || !this.root.contains(btn)) return;
    const act = btn.dataset.act;
    if (act === 'erase') this._erase();
    else if (act === 'shuffle') this._shuffle();
    else if (act === 'hint') this._hint();
    else if (act === 'buy') this._buy(btn.dataset.kind);
    else if (act === 'plain') this._plainHint();
    else if (act === 'pickx') this._endPick();
    else if (act === 'extras') this._openExtras();
    else if (act === 'help') this._openHelp();
    else if (act === 'close') this._closeModal();
    else if (act === 'next') this._next();
    else if (act === 'retry') { if (btn.dataset.daily) this._openDaily(this.lang); else this._open(this.n); }
    else if (act === 'daily') this._openDaily(this.lang);
    else if (act === 'board') this._openBoard();
    else if (act === 'lb') this._openLeaderboard();
    else if (act === 'play') this._play();
    else if (act === 'lang') this._switchLang();
    else if (act === 'menu') this._toSetup();
    else if (act === 'band') { if (WW_TIERS.includes(btn.dataset.band) && btn.dataset.band !== this.band) { this.band = btn.dataset.band; saveBand(this.band); this._render(); } }
  }

  /** Desktop: letters type into the pill (the wheel's letters only, respecting counts), Backspace, Enter
   *  submits, Space shuffles. */
  _handleKey(ev) {
    if (!this.root || this.dead) return;
    const m = this.root.querySelector('.ww-modal');
    if (m && !m.hidden) {
      if (ev.key === 'Escape') { ev.preventDefault(); this._closeModal(); }
      return;
    }
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key];
    if (this.view === 'setup' && step && ev.target && ev.target.closest && ev.target.closest('.ww-seg')) {
      ev.preventDefault();
      this.band = WW_TIERS[(WW_TIERS.indexOf(this.band) + step + WW_TIERS.length) % WW_TIERS.length];
      saveBand(this.band);
      this._render();
      const now = this.root.querySelector(`.ww-seg[data-band="${this.band}"]`);
      if (now) now.focus();
      return;
    }
    if (this.view !== 'play' || this.finishing || this.drag) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const onControl = ev.target && ev.target.closest && ev.target.closest('button, input, textarea, select, a');
    const k = ev.key;
    if (k === 'Backspace') { ev.preventDefault(); this.sel.pop(); this._paintWheel(false); return; }
    if (k === 'Escape') { this.sel = []; this._paintWheel(false); return; }
    if (k === 'Enter' && !onControl) { ev.preventDefault(); this._submitSel(); return; }
    if (k === ' ' && !onControl) { ev.preventDefault(); this._shuffle(); return; }
    if (k.length === 1 && /[a-zñ]/i.test(k)) {
      const ch = k.toUpperCase();
      const i = this.level.l.split('').findIndex((c, j) => c === ch && !this.sel.includes(j));
      if (i >= 0) { ev.preventDefault(); this.sel.push(i); this._paintWheel(false); }
    }
  }

  // --- sheets -------------------------------------------------------------------------------------

  _openHelp() {
    this._sheet(`
      <div class="gh-modal ww-dialog" role="dialog" aria-modal="true" aria-labelledby="ww-h">
        <button type="button" class="gh-modal__close" data-act="close" aria-label="${t('close_aria')}">&times;</button>
        <h2 class="gh-modal__title" id="ww-h">${t('how_title')}</h2>
        <p>${t('how_swipe')}</p>
        <p>${t('how_hints')}</p>
        <p>${t('how_extra')}</p>
        <p>${t('how_square')}</p>
        <p>${t('how_buy', { l: WW_PRICE.l, q: WW_PRICE.q, w: WW_PRICE.w })}</p>
        <p>${t('how_daily')}</p>
      </div>`);
  }

  _openExtras() {
    if (!this.level) return;
    const words = this.st.extra.slice().sort((a, b) => a.localeCompare(b));
    this._sheet(`
      <div class="gh-modal ww-dialog" role="dialog" aria-modal="true" aria-labelledby="ww-h">
        <button type="button" class="gh-modal__close" data-act="close" aria-label="${t('close_aria')}">&times;</button>
        <h2 class="gh-modal__title" id="ww-h"><span class="ww-h-star">${ICON_STAR}</span>${words.length}</h2>
        <ul class="ww-words" aria-label="${t('extras_title')}">${words.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
      </div>`);
  }

  _sheet(html) {
    const m = this.root.querySelector('.ww-modal');
    if (!m) return;
    if (m.hidden) this._opener = document.activeElement;
    m.innerHTML = html;
    m.hidden = false;
    const x = m.querySelector('.gh-modal__close');
    if (x) x.focus({ preventScroll: true });
  }
  _closeModal() {
    const m = this.root && this.root.querySelector('.ww-modal');
    if (!m) return;
    m.hidden = true;
    m.innerHTML = '';
    m.classList.remove('is-shop');
    const back = this._opener;
    this._opener = null;
    if (back && back.isConnected && back.focus) back.focus({ preventScroll: true });
  }

  /** A seam for headless checks (dev server only). */
  _installTestSeam() {
    if (!DEV_HOST) return;
    try {
      const ui = this;
      window.__wwTest = {
        ui,
        get level() { return ui.level; },
        get state() { return ui.st; },
        submit: (word) => ui._resolve(word),
        hint: () => ui._plainHint(),
        shop: () => ui._hint(),
        buy: (kind, cell) => ui._buy(kind, cell),
        get balance() { return ui._balance(); },
        get daily() { return ui.daily; },
      };
    } catch { /* no window */ }
  }
}

/** A random order of 0..n-1 that differs from `prev` when it can. */
function shuffled(n, prev) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let tries = 0; tries < 6; tries++) {
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    if (!prev || n < 3 || a.some((v, i) => v !== prev[i])) break;
  }
  return a;
}

// --- module contract -------------------------------------------------------------------------------

let instance = null;

export function init(container) {
  if (instance) instance.destroy();
  if (!document.querySelector('link[data-gh-ui-css="1"]')) {
    const ui = document.createElement('link');
    ui.rel = 'stylesheet';
    ui.href = new URL('../../css/ui.css', import.meta.url).href;
    ui.setAttribute('data-gh-ui-css', '1');
    document.head.appendChild(ui);
  }
  if (!document.querySelector('link[data-ww-css]')) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('../css/word-weaver.css', import.meta.url).href;
    link.dataset.wwCss = '1';
    document.head.appendChild(link);
  }
  instance = new WordWeaver(container);
  instance.mount();
}

export function destroy() {
  if (instance) instance.destroy();
  instance = null;
}

/** False on purpose: every accepted word and hint is saved, so leaving is lossless (see the header). */
export function isInProgress() { return false; }

/** A phone turned sideways (js/hub.js, js/sideways.js): the daily puzzle's clock holds as when the app is hidden, and runs
 *  on when upright (2026-11-12). */
export function onSideways(on) { try { if (instance) { if (on) instance._dailyHold(); else instance._dailyRun(); } } catch (err) { console.warn('[word-weaver] clock', err); } }
/** The hub's back: admin devices only, see the class's `back()`. */
export function back() { try { return !!(instance && instance.back()); } catch { return false; } }
export default { init, destroy, isInProgress, onSideways, back };

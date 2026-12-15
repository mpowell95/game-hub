// spelling-bee/js/ui.js - SPELLING BEE: a clone of the NYT game. One puzzle a day (the same for
// everyone), seven letters in a honeycomb, the centre letter in every word. The rules live in
// engine.js; this file is the DOM, input, autosave and the module contract.
//
// THE LAW applies here. `gamehub.spellingbee.save.v1` keeps every puzzle ever played, keyed by its
// letters, and its found words only ever GROW. Reaching Genius on a puzzle records ONE win,
// `recordResult('spellingbee', 'daily', true)`, guarded by the save's `recorded` flag.
//
// isInProgress() RETURNS FALSE, DELIBERATELY: every found word is saved at once, so leaving is
// lossless (the Contexto / Sudoku class).
import { DEV_SEAMS } from '../../js/seams.js';
import '../../js/theme.js';   // side effect: stamps .gh-dark so this screen themes standalone too
import { onViewportResize } from '../../js/viewport.js';
import { makeT, getLang, onLangChange } from '../../js/i18n.js';
import { recordResult, noteVoidedResult, recordSpellingBeeGenius, withMode, logPlayData } from '../../js/game-stats.js';
import { VOIDED_MATCHES, handAddFor } from '../../js/stats-corrections.js';
import {
  RANKS, GENIUS, QUEEN, MAX_LEN, loadData, dayKey, dayNumber, dateOfDay, puzzleAt, puzzleOf, fold, answersFor, extrasFor, totalPoints,
  rankThresholds, rankIndex, checkWord, praiseFor, scoreWord, isPangram, hintsFor, shuffled, answersShown,
} from './engine.js';
import STRINGS from './strings.js';
import { postProgress, watchDaily, watchFlags, watchOwn, needsPost, shownRows, voidedOn, byPoints } from './board.js';
import { bestNow, liveNow, whenLive, onLive, __setServerTimeForTest } from '../../js/server-time.js';
import { isLatePost } from '../../js/bee-fairplay.js';
import { logAction, flushLog, logConfirmed } from './log.js';
import { myCode } from '../../js/messages.js';
import { restoreFromServer } from './restore.js';
import { loadProfile } from '../../js/profile-store.js';
import { isAdminDevice } from '../../js/admin-config.js';

const t = makeT(STRINGS);
const CSS_MARK = 'data-spellingbee-css';
const SAVE_KEY = 'gamehub.spellingbee.save.v1';
const STATS_ID = 'spellingbee';
let instance = null;
const DATA_PROMISE = {};   // per language: the word list, fetched once per page

/** A word found under an older, bigger bonus list keeps counting (THE LAW rules 1-2: Matt's CRATCH,
 *  found 2026-10-26, before the list was hand-checked). Only words that passed checkWord were ever
 *  saved, so a stored word that still fits the puzzle's letters was accepted when it was found. */
const legal = (w, p) => typeof w === 'string' && w.length >= 4 && w.includes(p.center) && [...w].every((c) => p.letters.has(c));
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// The mark at Genius and above (Matt, 2026-10-27: "Obviously a bee should be the highest award").
const crestOf = (ri) => (ri === QUEEN ? '🐝' : '🧠');
/** A voided day this phone counted a Genius win for (js/stats-corrections.js): noted once, so the stats
 *  screens take the win back out. The save itself is untouched. */
function noteVoidedDays(save) {
  const me = myCode();
  if (!me) return;
  for (const [id, v] of Object.entries(VOIDED_MATCHES[STATS_ID] || {})) {
    const r = save && save.games && save.games[v.puzzle];
    if (v.winner !== me || !r || !r.recorded) continue;
    try { noteVoidedResult(STATS_ID, id, 'won'); } catch (err) { console.error('[spelling-bee] noting a voided day failed', err); }
  }
}
const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
const reduced = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

/** The puzzle language follows the hub's EN/ES setting (2026-10-26): Spanish players get Spanish words. */
// The puzzle language: this phone's EN/ES choice in the game (Matt, 2026-10-27: "add a language toggle
// within the Spelling Bee game"), else the hub's language. Only the words change; the screens keep the
// hub's language.
const LANG_KEY = 'gamehub.spellingbee.lang.v1';
const wordLang = () => {
  try { const v = localStorage.getItem(LANG_KEY); if (v === 'en' || v === 'es') return v; } catch { /* hub's */ }
  return getLang() === 'es' ? 'es' : 'en';
};

function getData(lang) {
  if (!DATA_PROMISE[lang]) DATA_PROMISE[lang] = loadData(lang).catch((err) => { DATA_PROMISE[lang] = null; throw err; });
  return DATA_PROMISE[lang];
}

function ensureCSS() {
  const uiHref = new URL('../../css/ui.css', import.meta.url).href;
  const hasUi = document.head.querySelector('link[data-gh-ui-css="1"]')
    || [...document.head.querySelectorAll('link[rel="stylesheet"]')].some((l) => l.href === uiHref);
  if (!hasUi) {
    const ui = document.createElement('link');
    ui.rel = 'stylesheet';
    ui.href = uiHref;
    ui.setAttribute('data-gh-ui-css', '1');
    document.head.appendChild(ui);
  }
  const href = new URL('../css/spelling-bee.css', import.meta.url).href;
  if (document.head.querySelector('[' + CSS_MARK + ']')
    || [...document.head.querySelectorAll('link[rel="stylesheet"]')].some((l) => l.href === href)) {
    return Promise.resolve();
  }
  return new Promise((res) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.setAttribute(CSS_MARK, '1');
    link.onload = link.onerror = () => res();
    document.head.appendChild(link);
    setTimeout(res, 2500);
  });
}

// --- save -------------------------------------------------------------------------------------
// { v:1, games: { "<centre>:<outer>": { day, found: [words in the order found], recorded, seenGenius, seenQueen } },
//   days: { "<en|es>:<day>": 1 } }   <- days counted as played (2026-10-28)

const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
function loadSave() {
  try {
    const v = JSON.parse(localStorage.getItem(SAVE_KEY) || '{}') || {};
    return { v: 1, games: isObj(v.games) ? v.games : {}, days: isObj(v.days) ? v.days : {} };
  } catch { return { v: 1, games: {}, days: {} }; }
}

/** One play per day per language with a word found (Matt, 2026-10-28: "Why would you only count it if
 *  someone reaches Genius?"); Genius is that play's win. Runs on every open and word, so days played
 *  before this counted too, from this phone's own save. A day whose Genius was already recorded (played
 *  and won together, the old way) is only marked. Marked only once the recorder took it. */
/** A puzzle counts only on its own day (Matt, 2026-10-28: "you have to do it on the correct day"): a word
 *  found on another local date counts for nothing. A word with no time (found before 2026-10-27) = on the day. */
const onDay = (r, ms) => !Number.isFinite(ms) || dayKey(new Date(ms)) === r.day;
const dayWords = (r) => { const tm = isObj(r.times) ? r.times : {}; return r.found.filter((w) => onDay(r, tm[w])); };
const dayOf = (key, r) => `${String(key).startsWith('es:') ? 'es' : 'en'}:${r.day || key}`;
/** Counts every day played not counted yet. Returns true when a result was recorded (the touch log starts again then). */
function countDays(save) {
  let changed = false, recorded = false;
  const byDay = new Map();
  for (const [key, r] of Object.entries(save.games)) {
    if (!isObj(r) || !Array.isArray(r.found) || !dayWords(r).length) continue;
    const d = dayOf(key, r);
    if (!save.days[d]) byDay.set(d, (byDay.get(d) || []).concat(r));
  }
  for (const [d, recs] of byDay) {
    if (!recs.some((r) => r.recorded)) {
      let st = null;
      // WHICH puzzle language (js/game-stats.js withMode, 2026-10-30), read off the day's key.
      try { st = withMode(() => ({ lang: d.startsWith('es:') ? 'es' : 'en' }), 'daily', () => recordResult(STATS_ID, 'daily', null)); } catch (err) { console.error('[spelling-bee] recordResult failed - day NOT counted', err); }
      if (!st) { console.error('[spelling-bee] day not counted yet; will retry on the next word or open'); break; }
      recorded = true;
    }
    save.days[d] = 1;
    changed = true;
  }
  if (changed) writeSave(save);
  return recorded;
}

/** Writes, then re-reads to prove it landed (THE LAW rule 6). */
function writeSave(save) {
  try {
    const s = JSON.stringify(save);
    localStorage.setItem(SAVE_KEY, s);
    if (localStorage.getItem(SAVE_KEY) !== s) throw new Error('re-read mismatch');
    return true;
  } catch (err) { console.error('[spelling-bee] save FAILED - progress may not survive a reload', err); return false; }
}

// --- for fun (2026-11-01, Matt) ---------------------------------------------------------------
// A past day this player never played can be played FOR FUN: its own store, never `games`, so nothing
// here can reach countDays, the Genius win, the daily board or the stats. Found words only grow (rule 2).
// { v:1, games: { "<centre>:<outer>": { day, found: [...], times: {word: ms}, revealed: ms } } }
// `revealed` = the player chose to see the answers: from then on that day is look-only.
const FUN_KEY = 'gamehub.spellingbee.fun.v1';
function loadFun() {
  try {
    const v = JSON.parse(localStorage.getItem(FUN_KEY) || '{}') || {};
    return { v: 1, games: isObj(v.games) ? v.games : {} };
  } catch { return { v: 1, games: {} }; }
}
function writeFun(fun) {
  try {
    const s = JSON.stringify(fun);
    localStorage.setItem(FUN_KEY, s);
    if (localStorage.getItem(FUN_KEY) !== s) throw new Error('re-read mismatch');
    return true;
  } catch (err) { console.error('[spelling-bee] for-fun save FAILED', err); return false; }
}
/** Words on this puzzle in the REAL save: such a day was played, so it is look-only. */
const playedReal = (save, key) => { const r = save.games[key]; return isObj(r) && Array.isArray(r.found) && r.found.some((w) => typeof w === 'string'); };

function recOf(save, puzzle, day) {
  let r = save.games[puzzle.key];
  if (!r || typeof r !== 'object') r = save.games[puzzle.key] = {};
  if (!Array.isArray(r.found)) r.found = [];
  r.found = r.found.filter((w) => typeof w === 'string');
  if (!r.day) r.day = day;
  return r;
}

// --- the honeycomb ----------------------------------------------------------------------------
// Flat-topped hexagons, circumradius 50, a 6-unit gap. Outer order: top, top right, bottom right,
// bottom, bottom left, top left (the NYT layout).
const HEX = '-50,0 -25,-43.3 25,-43.3 50,0 25,43.3 -25,43.3';
const G = 6;
const DY = 86.6 + G;
const DX = 75 + G * 0.866;
const SPOTS = [[0, 0], [0, -DY], [DX, -DY / 2], [DX, DY / 2], [0, DY], [-DX, DY / 2], [-DX, -DY / 2]];
const NEAR = 72;   // how far from a letter's centre a touch still counts for it (_nearCell)

const ICON = {
  hints: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1.1 2.2h5c.1-1 .5-1.7 1.1-2.2A6 6 0 0 0 12 3z"/></svg>',
  yesterday: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/><path d="M12 7v5l3 2"/></svg>',
  rankings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 21h8M12 17v4"/><path d="M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/></svg>',
  help: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M9.3 9.2a2.7 2.7 0 0 1 5.1 1.3c0 1.8-2.4 2.1-2.4 4"/><path d="M12 17.6v.01"/></svg>',
  shuffle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8"/><path d="M4 3v5h5"/><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16"/><path d="M20 21v-5h-5"/></svg>',
  past: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
  fwd: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
};

class SpellingBee {
  constructor(container) {
    this.container = container;
    this.disposed = false;
    this.data = null;
    this.input = '';
    this.open = false;          // the found-words panel
    this._timers = new Set();
    this._overlay = null;
  }

  async mount() {
    this.container.innerHTML = `<div class="sb-root"><div class="sb-center">${esc(t('loading'))}</div></div>`;
    this.root = this.container.querySelector('.sb-root');
    // Admin devices only: the text-size fixes in spelling-bee.css (.sb-adm), 2026-12-15 test pass.
    try { if (isAdminDevice()) this.root.classList.add('sb-adm'); } catch { /* players: unchanged */ }
    this._positionRoot();
    this._offResize = onViewportResize(() => { this._positionRoot(); this._layoutPanel(); });
    this._onKey = (ev) => this._handleKey(ev);
    document.addEventListener('keydown', this._onKey);
    this._onVis = () => {
      this._log(document.hidden ? 'hidden' : 'visible');
      if (document.hidden) flushLog(); else this._checkDay();
    };
    document.addEventListener('visibilitychange', this._onVis);
    this._dayTimer = setInterval(() => this._checkDay(), 60000);
    this._offLive = onLive(() => this._checkDay());   // the server's clock arrived: today may differ
    await ensureCSS();
    if (this.disposed) return;
    this._offLang = onLangChange(() => { if (this.data && this.data.lang !== wordLang()) { this._closeOverlay(); this._load(); } });
    this._load();
  }

  async _load() {
    try {
      this.data = await getData(wordLang());
    } catch (err) {
      if (this.disposed) return;
      console.error('[spelling-bee] data', err);
      this._renderError();
      return;
    }
    if (this.disposed) return;
    await this._restore();
    if (this.disposed) return;
    this._startDay();
  }

  /** Put back words this code found that this phone's save lacks (a re-added app, a second phone):
   *  spelling-bee/js/restore.js. Waits at most 2.5 s; after that it changes nothing this open. */
  async _restore() {
    let live = true;
    try {
      const todayN = dayNumber(this.data.epoch, new Date(bestNow()));
      await Promise.race([
        restoreFromServer(this.data, loadSave(), todayN, { alive: () => live && !this.disposed, write: writeSave }),
        new Promise((r) => setTimeout(r, 2500)),
      ]);
    } catch (err) { console.warn('[spelling-bee] could not check the server for missing words', err); }
    live = false;
  }

  _renderError() {
    this.root.innerHTML = `<div class="sb-center"><p>${esc(t('load_error'))}</p>
      <button type="button" class="gh-btn gh-btn--primary" data-act="retry">${esc(t('try_again'))}</button></div>`;
    this.root.querySelector('[data-act="retry"]').addEventListener('click', () => this._load());
  }

  // --- the day's puzzle ------------------------------------------------------------------------

  /** Day n's puzzle (default today). Past days play exactly like today: same save, same Genius win.
   *  `old` = the day's RETIRED letters (swapped 2026-10-26 for a fuller puzzle): still playable, so
   *  progress on it stays visible (THE LAW rule 1). */
  _startDay(n, old, how) {
    // The SERVER's date (2026-10-29): a phone clock set ahead used to open tomorrow's puzzle as today
    // (js/server-time.js; offline = the last measured gap, else the phone clock).
    this.todayN = dayNumber(this.data.epoch, new Date(bestNow()));
    this.n = (Number.isInteger(n) && n >= 0 && n <= this.todayN) ? n : this.todayN;
    this.day = dayKey(dateOfDay(this.data.epoch, this.n));
    this.old = !!(old && this.data.retired[this.n] === old);
    this.puzzle = this.old ? puzzleOf(old, this.data.lang) : puzzleAt(this.data, this.n);
    this.answers = answersFor(this.data, this.puzzle);
    this.answerSet = new Set(this.answers);
    this.extraSet = new Set(extrasFor(this.data, this.puzzle));
    this.max = totalPoints(this.answers, this.puzzle);
    this.save = loadSave();
    if (countDays(this.save)) this._sbSess = null;
    noteVoidedDays(this.save);
    // Past days (Matt, 2026-11-01): today is played as always. A past day with words in the real save is
    // look-only ('review'); any other past day is played FOR FUN in its own store ('fun'), and becomes
    // look-only once its answers are seen. `how`: 'play' or 'reveal', from the missed-day popup.
    this.fun = null;
    if (this.n === this.todayN && !this.old) this.mode = 'live';
    else if (playedReal(this.save, this.puzzle.key)) this.mode = 'review';
    else {
      this.fun = loadFun();
      let fr = this.fun.games[this.puzzle.key];
      if (!isObj(fr)) fr = this.fun.games[this.puzzle.key] = { day: this.day, found: [] };
      if (!Array.isArray(fr.found)) fr.found = [];
      fr.found = fr.found.filter((w) => typeof w === 'string');
      if (!fr.day) fr.day = this.day;
      if (how === 'reveal' && !fr.revealed) fr.revealed = bestNow();
      if (how) writeFun(this.fun);
      this.mode = fr.revealed ? 'review' : 'fun';
    }
    this.rec = this.fun ? this.fun.games[this.puzzle.key] : recOf(this.save, this.puzzle, this.day);
    // Keep only words that still count for the SCORE, but never drop a stored word (rule 5).
    this.found = new Set(this.rec.found.filter((w) => this.counts(w) || legal(w, this.puzzle)));
    this.outer = this.puzzle.outer.slice();
    this._settle = null;
    this._busy = false;
    this.input = '';
    this.open = false;
    this._render();
    this._maybeRecord();
    // The daily board for THIS puzzle: watched while it is on screen, and our count posted if behind.
    if (this._stopBoard) this._stopBoard();
    if (this._stopFlags) this._stopFlags();
    if (this._stopOwn) this._stopOwn();
    this.boardRows = [];
    this.boardFlags = {};
    this.boardOwn = {};
    const key = this.puzzle.key;
    this._stopFlags = watchFlags(key, (f) => {
      if (this.disposed || !this.puzzle || this.puzzle.key !== key) return;
      this.boardFlags = f;
      if (this._overlay && this._overlay.dataset.kind === 'board') this._openBoard();
    });
    this._stopOwn = watchOwn(key, (o) => {
      if (this.disposed || !this.puzzle || this.puzzle.key !== key) return;
      this.boardOwn = o;
      if (this._overlay && this._overlay.dataset.kind === 'board') this._openBoard();
    });
    this._stopBoard = watchDaily(key, (rows) => {
      if (this.disposed || !this.puzzle || this.puzzle.key !== key) return;
      this.boardRows = rows;
      if (this._overlay && this._overlay.dataset.kind === 'board') this._openBoard();
    });
    this._postSoon(0);
    this._log('open', { r: `day ${this.n}${this.old ? ' old' : ''}${this.mode === 'live' ? '' : ' ' + this.mode}` });
    flushLog();   // anything queued from an earlier session (offline, closed too fast)
    try { if (DEV_SEAMS) window.__sbTest = { ui: this, answers: this.answers, submit: (w) => { this.input = w; this.submit(); }, play: (d, old, how) => this._startDay(d, old, how), liveTime: (o) => __setServerTimeForTest(o) }; } catch { /* ignore */ }
  }

  _checkDay() {
    if (!this.data || this.disposed) return;
    const tn = dayNumber(this.data.epoch, new Date(bestNow()));
    if (tn === this.todayN) return;
    // Midnight: today's puzzle moves on to the new day; a past puzzle being played stays put.
    if (this.n === this.todayN && !this.old) { this._closeOverlay(); this._startDay(); } else this.todayN = tn;
  }

  /** An answer or a bonus word (a rarer real word: scores, never counted in hints or ranks). */
  counts(w) { return this.answerSet.has(w) || this.extraSet.has(w); }

  /** The rank shown. A puzzle that already reached Genius stays at least Genius (rule 2): the
   *  2026-10-26 bigger word list raised every total, and an earned Genius never goes backwards. */
  rank() {
    let all = true;
    for (const w of this.answers) if (!this.found.has(w)) { all = false; break; }
    const i = rankIndex(this.score, this.max, all);
    return this.rec.recorded && i < GENIUS ? GENIUS : i;
  }

  get score() {
    let s = 0;
    for (const w of this.found) s += scoreWord(w, this.puzzle);
    return s;
  }

  /** Words, points and rank from words found on this puzzle's own day (`onDay`): what the board and the
   *  stats count. A Genius recorded on the day (or before word times existed) keeps its floor. */
  _dayStats() {
    const words = dayWords(this.rec).filter((w) => this.found.has(w));
    const set = new Set(words);
    let dp = 0;
    for (const w of words) dp += scoreWord(w, this.puzzle);
    let dr = rankIndex(dp, this.max, this.answers.every((w) => set.has(w)));
    if (this.rec.recorded && dr < GENIUS && onDay(this.rec, this.rec.geniusAt)) dr = GENIUS;
    return { dw: words.length, dp, dr };
  }

  // --- render ----------------------------------------------------------------------------------

  _render() {
    if (this.mode === 'review') { this._renderReview(); return; }
    const fun = this.mode === 'fun';
    this.root.innerHTML = `
      <div class="sb-hud">
        <span class="sb-hud-fill"></span>
        <button type="button" class="sb-langbtn" data-act="lang" aria-label="${esc(t('lang_aria'))}">${this.data.lang === 'es' ? 'ES' : 'EN'}</button>
        <button type="button" class="sb-iconbtn" data-act="past" aria-label="${esc(t('past_aria'))}">${ICON.past}</button>
        <button type="button" class="sb-iconbtn" data-act="hints" aria-label="${esc(t('hints_aria'))}">${ICON.hints}</button>
        <button type="button" class="sb-iconbtn" data-act="yesterday" aria-label="${esc(t('yesterday_aria'))}"${this.n > 0 && !fun ? '' : ' hidden'}>${ICON.yesterday}</button>
        ${fun ? `<button type="button" class="sb-iconbtn" data-act="reveal" aria-label="${esc(t('see_answers'))}">${ICON.eye}</button>` : ''}
        <button type="button" class="sb-iconbtn" data-act="board" aria-label="${esc(t('board_aria'))}">${ICON.rankings}</button>
        <button type="button" class="sb-iconbtn" data-act="help" aria-label="${esc(t('help_aria'))}">${ICON.help}</button>
      </div>
      <button type="button" class="sb-progress" data-act="rankings" data-role="progress"></button>
      <div class="sb-wordsbar">
        <button type="button" class="sb-found" data-act="toggle" aria-label="${esc(t('found_aria'))}" aria-expanded="false">
          <span class="sb-found-list" data-role="recent"></span>
          <span class="sb-chev">${ICON.chevron}</span>
        </button>
      </div>
      <div class="sb-main">
        <div class="sb-msg" data-role="msg" aria-live="polite"></div>
        <div class="sb-input" data-role="input" aria-live="off"></div>
        <div class="sb-hivewrap">
          <svg class="sb-hive" data-role="hive" viewBox="-134 -140 268 280" role="group" aria-label="${esc(t('title'))}">
            ${SPOTS.map(([x, y], i) => `<g class="sb-cell${i === 0 ? ' is-center' : ''}" data-i="${i}" transform="translate(${x} ${y})" role="button" tabindex="0">
              <g class="sb-cell-in"><polygon points="${HEX}"/><text x="0" y="2" text-anchor="middle" dominant-baseline="central"></text></g></g>`).join('')}
          </svg>
        </div>
        <div class="sb-controls">
          <button type="button" class="sb-pill" data-act="delete">${esc(t('delete'))}</button>
          <button type="button" class="sb-pill sb-round" data-act="shuffle" aria-label="${esc(t('shuffle_aria'))}">${ICON.shuffle}</button>
          <button type="button" class="sb-pill" data-act="enter">${esc(t('enter'))}</button>
        </div>
        <div class="sb-panel" data-role="panel" hidden></div>
      </div>`;
    this.el = {
      progress: this.root.querySelector('[data-role="progress"]'),
      recent: this.root.querySelector('[data-role="recent"]'),
      toggle: this.root.querySelector('[data-act="toggle"]'),
      msg: this.root.querySelector('[data-role="msg"]'),
      input: this.root.querySelector('[data-role="input"]'),
      hive: this.root.querySelector('[data-role="hive"]'),
      panel: this.root.querySelector('[data-role="panel"]'),
      cells: [...this.root.querySelectorAll('.sb-cell')],
    };
    if (!this._onClick) {
      this._onClick = (ev) => this._handleClick(ev);
      this.root.addEventListener('click', this._onClick);
      this._onDown = (ev) => this._handleDown(ev);
      this.root.addEventListener('pointerdown', this._onDown);
    }
    this._paintLetters();
    this._paintInput();
    this._paintProgress();
    this._paintFound();
  }

  _paintLetters() {
    const letters = [this.puzzle.center, ...this.outer];
    this.el.cells.forEach((c, i) => {
      c.querySelector('text').textContent = letters[i].toUpperCase();
      c.dataset.letter = letters[i];
      c.setAttribute('aria-label', letters[i].toUpperCase());
    });
  }

  _paintInput() {
    const html = [...this.input].map((ch) => {
      const cls = ch === this.puzzle.center ? 'is-center' : this.puzzle.letters.has(ch) ? '' : 'is-bad';
      return `<span class="${cls}">${esc(ch.toUpperCase())}</span>`;
    }).join('');
    this.el.input.innerHTML = `<span class="sb-input-text">${html}<span class="sb-caret"></span></span>`;
    // Long words shrink to fit (NYT does the same).
    const len = this.input.length;
    this.el.input.style.setProperty('--sb-in-fs', (len > 14 ? 22 : len > 10 ? 26 : 30) + 'px');
  }

  _paintProgress() {
    const sc = this.score;
    const ri = this.rank();
    const shown = Math.min(ri, GENIUS);
    const dots = [];
    for (let i = 0; i <= GENIUS; i++) {
      const cls = i < shown ? 'is-past' : i === shown ? 'is-now' : '';
      dots.push(`<span class="sb-dot ${cls}" style="left:calc(16px + (100% - 32px) * ${(i / GENIUS).toFixed(4)})">${i === shown ? `<b>${sc}</b>` : ''}</span>`);
    }
    // A past day's date sits over the rank (2026-10-27: the HUD's left end is the hub's Back button now
    // that the EN/ES button joined the icons).
    const date = this.n < this.todayN || this.old ? `<small class="sb-rank-date">${esc(this._fmt(this.n, { month: 'short', day: 'numeric' }))}${this.mode === 'fun' ? ` <span class="sb-fun-tag">${esc(t('fun_tag'))}</span>` : ''}</small>` : '';
    this.el.progress.innerHTML = `<span class="sb-rank">${date}${esc(t('rank_' + RANKS[ri].id))}</span>
      <span class="sb-track"><span class="sb-line"></span>${dots.join('')}</span>`;
    this.el.progress.setAttribute('aria-label', `${t('rank_' + RANKS[ri].id)}, ${t('points_n', { n: sc })}`);
  }

  _paintFound() {
    const n = this.found.size;
    const order = this.rec.found.filter((w) => this.found.has(w));
    this.el.recent.innerHTML = this.open
      ? `<span class="sb-found-count">${esc(n === 1 ? t('words_1') : t('words_n', { n }))}</span>`
      : (n ? order.slice().reverse().map((w) => `<span class="${this._cls(w)}">${esc(this._show(w))}</span>`).join('')
        : `<span class="sb-found-count">${esc(t('words_n', { n: 0 }))}</span>`);
    this.el.toggle.setAttribute('aria-expanded', this.open ? 'true' : 'false');
    this.el.toggle.classList.toggle('is-open', this.open);
    this.el.panel.hidden = !this.open;
    if (this.open) this._layoutPanel();
  }

  /** A word as shown: capitalised (Spanish is written without accents, Ñ included). */
  _show(w) { return cap(w); }

  _cls(w) { return !this.answerSet.has(w) ? 'is-bonus' : isPangram(w, this.puzzle) ? 'is-pangram' : ''; }

  /** The open word list: alphabetical, top to bottom then left to right; every word in full,
   *  each column as wide as its longest word, scrolling sideways when it is wider than the screen. */
  _layoutPanel() {
    if (!this.open || !this.el || !this.el.panel) return;
    const words = [...this.found].sort();
    const p = this.el.panel;
    p.innerHTML = `<ul class="sb-panel-list">${words.map((w) => `<li class="${this._cls(w)}">${esc(this._show(w))}</li>`).join('')}</ul>`;
    const ul = p.firstChild;
    const fit = Math.max(1, Math.floor((p.clientHeight - 24) / 26));
    const rows = Math.max(1, Math.min(fit, Math.ceil(words.length / 2)));
    ul.style.setProperty('--sb-rows', String(rows));
    p.scrollLeft = 0;
  }

  // --- input -----------------------------------------------------------------------------------

  _handleDown(ev) {
    // Delete / shuffle / Enter act on the touch itself, like the letters (2026-11-08, Matt: "they don't
    // always register"). A `click` is dropped by iOS when the finger slides a little or taps come fast.
    // The click that follows is ignored (`_ctlDown`); a click with no touch before it (keyboard,
    // VoiceOver) still works.
    const ctl = ev.target.closest && ev.target.closest('.sb-controls [data-act]');
    this._ctlDown = null;
    if (ctl) {
      if (this._overlay || ev.button > 0) return;
      ev.preventDefault();
      this._ctlDown = ctl;
      this._control(ctl.dataset.act);
      return;
    }
    const cell = ev.target.closest && (ev.target.closest('.sb-cell') || this._nearCell(ev));
    if (!cell || this._overlay || this.mode === 'review') return;
    ev.preventDefault();
    this._press(cell);
    this.type(cell.dataset.letter);
  }

  /** A touch in the gaps between the letters, or just outside the hive, goes to the nearest letter
   *  (2026-11-08, Matt: make the letters easier to press). Up to NEAR units from its centre (the
   *  hexagon itself reaches 43-50). Never on a button or the open word list, so Delete / shuffle / Enter keep theirs. */
  _nearCell(ev) {
    const hive = this.el && this.el.hive;
    if (!hive || !hive.getScreenCTM || !ev.target.closest('.sb-main') || ev.target.closest('.sb-controls, .sb-panel, button')) return null;
    const m = hive.getScreenCTM();
    if (!m) return null;
    const pt = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m.inverse());
    let best = -1, bestD = Infinity;
    SPOTS.forEach(([x, y], i) => { const d = Math.hypot(pt.x - x, pt.y - y); if (d < bestD) { bestD = d; best = i; } });
    return best >= 0 && bestD <= NEAR ? this.el.cells[best] : null;
  }

  _press(cell) {
    cell.classList.remove('is-pressed');
    void cell.getBoundingClientRect();
    cell.classList.add('is-pressed');
    this._later(() => cell.classList.remove('is-pressed'), 140);
  }

  _handleClick(ev) {
    const btn = ev.target.closest('[data-act]');
    if (!btn || !this.root.contains(btn)) return;
    const a = btn.dataset.act;
    if (a === 'delete' || a === 'shuffle' || a === 'enter') {
      const done = this._ctlDown === btn;
      this._ctlDown = null;
      if (!done) this._control(a);
    }
    else if (a === 'toggle') { this.open = !this.open; this._paintFound(); if (this.open) this._log('list'); }
    else if (a === 'hints') this._openHints();
    else if (a === 'yesterday') this._openYesterday();
    else if (a === 'past') this._openPast();
    else if (a === 'rankings') this._openRankings();
    else if (a === 'board') this._openBoard();
    else if (a === 'lang') this._switchLang();
    else if (a === 'help') this._openHelp();
    else if (a === 'reveal') this._askReveal();
    else if (a === 'rv-words') this._openList('words');
    else if (a === 'rv-bonus') this._openList('bonus');
    else if (a === 'retry') this._load();
  }

  _control(a) {
    if (a === 'delete') this.backspace();
    else if (a === 'shuffle') this.shuffle();
    else if (a === 'enter') this.submit();
  }

  _handleKey(ev) {
    if (!this.puzzle || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (this._overlay) { if (ev.key === 'Escape') this._closeOverlay(); return; }
    const k = ev.key;
    const ch = k.length === 1 ? fold(k) : '';   // á -> a; ñ stays ñ (its own letter)
    if (this.mode === 'review') return;
    if (/^[a-zñ]$/.test(ch)) { this.type(ch); const i = [this.puzzle.center, ...this.outer].indexOf(ch); if (i >= 0) this._press(this.el.cells[i]); ev.preventDefault(); }
    else if (k === 'Backspace') { this.backspace(); ev.preventDefault(); }
    else if (k === 'Enter') { this.submit(); ev.preventDefault(); }
    else if (k === ' ') { this.shuffle(); ev.preventDefault(); }
  }

  type(ch) {
    if (this._settle) this._settle();
    if (!this.puzzle || this._busy || this.mode === 'review') return;
    if (this.open) { this.open = false; this._paintFound(); }
    if (this.input.length >= MAX_LEN + 1) return;
    if (!this.input) this._typeAt = Date.now();   // the log's `k`: first letter to Enter
    this.input += ch;
    this._paintInput();
  }

  backspace() {
    if (this._settle) { this._settle(); return; }   // the shown word is already on its way out
    if (this._busy || !this.input || this.mode === 'review') return;
    this.input = this.input.slice(0, -1);
    this._log('del', { w: this.input });
    this._paintInput();
  }

  shuffle() {
    if (!this.puzzle || this.mode === 'review') return;
    this._log('shuffle');
    this.outer = shuffled(this.outer);
    if (reduced()) { this._paintLetters(); return; }
    this.el.hive.classList.add('is-shuffling');
    this._later(() => { this._paintLetters(); this.el.hive.classList.remove('is-shuffling'); }, 160);
  }

  submit() {
    if (!this.puzzle || this._busy || !this.input || this.mode === 'review') return;
    this._checkDay();
    const word = this.input;
    const why = checkWord(word, this.puzzle, this.answerSet, this.found, this.extraSet);
    this._log('guess', { w: word, r: why || (this.answerSet.has(word) ? 'ok' : 'bonus'), k: this._typeAt ? Date.now() - this._typeAt : undefined });
    // PRIVATE play log only (2026-11-25): every word submitted on THIS screen since its last recorded result, with the
    // ms since then, sent in the Genius result's log (`x.sess`, js/trip-wires/spellingbee.js). Never saved.
    try {
      const k = this.puzzle.key;
      if (!this._sbSess || this._sbSess.k !== k) this._sbSess = { k, t0: Date.now(), ev: [], cut: 0 };
      if (this._sbSess.ev.length < 500) this._sbSess.ev.push([String(word).slice(0, 24), why ? String(why).slice(0, 12) : (this.answerSet.has(word) ? 'ok' : 'bonus'), Date.now() - this._sbSess.t0]);
      else this._sbSess.cut++;
    } catch { /* private log only */ }
    if (why) { this._reject(why); return; }
    const before = this.rank();
    this.found.add(word);
    this.rec.found.push(word);
    // When each word was found (Matt, 2026-10-26: "Just record when he plays"). Parallel to `found`,
    // additive; words found before this have no time.
    const now = bestNow();   // the server's clock when known (2026-10-29), so a phone set back cannot date a word
    if (!this.rec.times || typeof this.rec.times !== 'object') this.rec.times = {};
    this.rec.times[word] = now;
    if (!this.rec.geniusAt && this.rank() >= GENIUS) this.rec.geniusAt = now;
    if (this.fun) writeFun(this.fun); else writeSave(this.save);
    const pts = scoreWord(word, this.puzzle);
    // A bonus word (a rarer real word, not in the hints) says so (Matt, 2026-10-26).
    const praise = this.answerSet.has(word) ? praiseFor(word, this.puzzle) : 'bonus';
    this._toast(t('praise_' + praise), praise === 'pangram' ? 'is-pangram' : 'is-good', pts);
    this._feedback('is-accepted', reduced() ? 0 : 450);
    this._paintProgress();
    this._paintFound();
    this._maybeRecord();
    this._postSoon(2500);
    const after = this.rank();
    if (after !== before && after >= GENIUS) this._celebrate(after);
  }

  _reject(why) {
    this._toast(t(why), 'is-bad');
    this._feedback(reduced() ? '' : 'is-shake', 700);
  }

  /** The accepted / refused word stays up for `ms`, then clears. Typing during it ends it at once,
   *  so the next word's first letter is never lost (Matt, 2026-10-26: "_ATCH", HATCH then LATCH lost
   *  the L every time). */
  _feedback(cls, ms) {
    this._busy = true;
    if (cls) this.el.input.classList.add(cls);
    const done = () => {
      if (this._settle !== done) return;
      this._settle = null;
      this._busy = false;
      this.input = '';
      if (cls) this.el.input.classList.remove(cls);
      this._paintInput();
    };
    this._settle = done;
    this._later(done, ms);
  }

  _toast(text, cls, pts) {
    const m = this.el.msg;
    m.innerHTML = `<span class="sb-toast ${cls}">${esc(text)}</span>${pts ? `<span class="sb-plus">+${pts}</span>` : ''}`;
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => { if (!this.disposed) m.innerHTML = ''; }, 1100);
  }

  _later(fn, ms) {
    const id = setTimeout(() => { this._timers.delete(id); if (!this.disposed) fn(); }, ms);
    this._timers.add(id);
  }

  // --- stats -----------------------------------------------------------------------------------

  /** The day counted as played (countDays), then one win per puzzle, the first time it reaches Genius:
   *  the win alone when the day is already counted. Flags set only once the recorder took it. */
  _maybeRecord() {
    if (countDays(this.save)) this._sbSess = null;   // a result was recorded: the touch log starts again
    if (this.fun) return;   // for fun: never a stat (its rec lives in the fun store)
    if (this.rec.recorded || this._dayStats().dr < GENIUS) return;
    const counted = !!this.save.days[dayOf(this.puzzle.key, this.rec)];
    let st = null;
    // The play's private data rides on the Genius result (2026-11-25): the words, their times, and this screen's submits.
    const lang = this.data.lang === 'es' ? 'es' : 'en';
    const log = () => ({ key: this.puzzle.key, day: this.rec.day || null, lang, pts: this.score, max: this.max, rank: this.rank(), words: (this.rec.found || []).slice(0, 400),
      times: this._times(), answers: this.answers.length, geniusAt: this.rec.geniusAt || null, sess: this._sbSess && this._sbSess.k === this.puzzle.key ? this._sbSess : null });
    try { st = counted ? withMode(() => ({ lang }), 'daily', () => recordSpellingBeeGenius(), { log }) : withMode(() => ({ lang }), 'daily', () => recordResult(STATS_ID, 'daily', true), { log }); } catch (err) { console.error('[spelling-bee] recordResult failed - Genius NOT recorded', err); }
    if (!st) { console.error('[spelling-bee] Genius not recorded yet; will retry on the next word or open'); return; }
    this.rec.recorded = true;
    this._sbSess = null;
    this.save.days[dayOf(this.puzzle.key, this.rec)] = 1;
    writeSave(this.save);
    noteVoidedDays(this.save);
    this._privateSummary('genius');
  }

  /** PRIVATE play data (admin play log `x`, 2026-11-16): the day's points, rank and every word found in order with its
   *  time, at Genius and at Queen. Every guess is already in beeLog; this adds what that does not hold. Never throws. */
  _privateSummary(what) {
    try {
      if (this.fun) return;
      logPlayData(STATS_ID, what, () => ({ key: this.puzzle.key, day: this.rec.day || null, lang: this.data.lang === 'es' ? 'es' : 'en', pts: this.score, max: this.max, rank: this.rank(), day_: this._dayStats(),
        words: this.rec.found || [], times: this._times(), answers: this.answers.length, found: this.found.size, geniusAt: this.rec.geniusAt || null }),
      { mode: () => ({ lang: this.data.lang === 'es' ? 'es' : 'en' }), diff: 'daily', key: String(this.puzzle.key).slice(0, 40) });
    } catch { /* private log only */ }
  }

  _celebrate(ri) {
    const key = ri === QUEEN ? 'seenQueen' : 'seenGenius';
    if (this.rec[key]) return;
    this.rec[key] = true;
    if (ri === QUEEN) this._privateSummary('queen');
    if (this.fun) writeFun(this.fun); else writeSave(this.save);
    this._later(() => this._openOverlay('win', `
      <button type="button" class="gh-modal__close" data-ov="close" aria-label="${esc(t('close_aria'))}">&times;</button>
      <div class="sb-win-bee" aria-hidden="true">${crestOf(ri)}</div>
      <h2 class="gh-modal__title sb-win-title">${esc(t(ri === QUEEN ? 'queen_title' : 'genius_title'))}</h2>
      <p class="sb-win-pts">${esc(t('points_n', { n: this.score }))}</p>
      <div class="gh-modal__actions"><button type="button" class="gh-btn gh-btn--block sb-keep" data-ov="close">${esc(t('keep_going'))}</button></div>`), 700);
  }

  // --- overlays --------------------------------------------------------------------------------

  _openOverlay(kind, html) {
    const was = this._overlay ? this._overlay.dataset.kind : null;   // a refresh or a month flip is not a new open
    this._closeOverlay(kind === was);
    const ov = document.createElement('div');
    ov.className = 'gh-overlay sb-overlay';
    ov.dataset.kind = kind;
    if (kind !== was) this._log(kind);   // hints, yesterday, past, board, rankings, help, win
    ov.innerHTML = `<div class="gh-modal sb-modal sb-modal--${kind}" role="dialog" aria-modal="true">${html}</div>`;
    ov.addEventListener('click', (ev) => {
      if (ev.target === ov || ev.target.closest('[data-ov="close"]')) this._closeOverlay();
    });
    this.root.appendChild(ov);
    this._overlay = ov;
    this._fitLines(ov);
    const c = ov.querySelector('.gh-modal__close');
    if (c) { try { c.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }

  _closeOverlay(refresh = false) {
    if (!this._overlay) return;
    if (!refresh) this._log('shut', { r: this._overlay.dataset.kind });   // a sheet closed (log.js)
    this._overlay.remove();
    this._overlay = null;
  }

  /** Every `.sb-fit` line on one row: shrink until it fits, 11px floor (docs/BUILDING-A-GAME.md). */
  _fitLines(ov) {
    ov.querySelectorAll('.sb-fit').forEach((el) => {
      let fs = parseFloat(getComputedStyle(el).fontSize) || 15;
      while (el.scrollWidth > el.clientWidth + 1 && fs > 11) { fs -= 0.5; el.style.fontSize = fs + 'px'; }
    });
  }

  _closeBtn() { return `<button type="button" class="gh-modal__close" data-ov="close" aria-label="${esc(t('close_aria'))}">&times;</button>`; }

  // --- the daily board (board.js) -------------------------------------------------------------

  /** EN <-> ES puzzle words, remembered on this phone. Both saves are kept (keys differ by language). */
  _switchLang() {
    const next = this.data.lang === 'es' ? 'en' : 'es';
    try { localStorage.setItem(LANG_KEY, next); } catch { /* this session only */ }
    this._log('lang', { r: next });
    this._closeOverlay();
    this._load();
  }

  /** Every guess and action, timed (log.js; Matt, 2026-10-27: "Everything."). Never shown in the game. */
  _log(e, extra) {
    // For fun (2026-11-01): every action is still logged, as 'f' + its name, so no fair-play rule
    // (js/bee-fairplay.js reads 'guess', 'open', 'win', ...) ever reads a for-fun play as real.
    if (this.mode === 'fun') e = ('f' + e).slice(0, 12);
    if (this.puzzle) { try { logAction(this.puzzle.key, e, extra); } catch (err) { console.error('[spelling-bee] log', err); } }
  }

  _postSoon(ms) {
    clearTimeout(this._postT);
    this._postT = null;
    if (this.fun) return;   // for fun: never on the board
    if (!needsPost(this.puzzle.key, this.found.size)) return;
    this._postT = setTimeout(() => { this._postT = null; this._post(); }, ms);
  }

  /** Play times for the board row: first word, Genius, and every timed word as seconds after the first
   *  ("12,40,95"). Never shown in the game; read with tools/read-bee-times.mjs. */
  _times() {
    const tm = (this.rec.times && typeof this.rec.times === 'object') ? this.rec.times : {};
    const ms = this.rec.found.map((w) => tm[w]).filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
    if (!ms.length) return null;
    const out = { t0: ms[0], ts: ms.map((x) => Math.round((x - ms[0]) / 1000)).join(',').slice(0, 3000) };
    if (Number.isFinite(this.rec.geniusAt)) out.tg = this.rec.geniusAt;
    return out;
  }

  _post() {
    if (!this.puzzle || this.fun) return;
    // Over a day after the puzzle's day: no post (2026-10-29). Such a post counts only what the log
    // proves, and it would replace the row's on-time `at` (js/bee-fairplay.js isLatePost).
    if (isLatePost(this.day, bestNow())) return;
    postProgress(this.puzzle.key, { words: this.found.size, points: this.score, rank: this.rank(), times: this._times(), day: this._dayStats() }).catch(() => {});
  }

  /** Everyone's word count on the puzzle shown, ours live from this screen (not the board's copy). */
  /** The day's board, English and Spanish as two sections (Matt, 2026-10-27: "show both english and spanish.
   *  separate, but both visible"). The puzzle being played comes first, its own row live from this screen. */
  _openBoard() {
    const other = this.data.lang === 'es' ? 'en' : 'es';
    this._watchOther(other);
    const mine = this._boardSection(this.data.lang, this.boardRows, this.max, true, voidedOn(this.puzzle.key, this.boardFlags), this.boardOwn, this.day, this.puzzle.key);
    const o = this._other;
    const theirs = this._boardSection(other, o ? o.rows : [], o ? o.max : 0, false, o && o.key ? voidedOn(o.key, o.flags) : new Set(), o ? o.own : {}, o ? o.day : '', o && o.key ? o.key : '');
    const title = this.n === this.todayN && !this.old ? t('today') : this._fmt(this.n, { month: 'short', day: 'numeric' });
    this._openOverlay('board', `${this._closeBtn()}<h2 class="gh-modal__title">${esc(title)}</h2>${mine}${theirs}`);
    // No scrolling: drop the lowest rows (never ours), from the longer list first, and say how many.
    const m = this._overlay.querySelector('.gh-modal');
    const lists = [...this._overlay.querySelectorAll('.sb-board')];
    const cuts = new Map(lists.map((ol) => [ol, 0]));
    const removable = (ol) => [...ol.children].filter((x) => !x.classList.contains('is-me') && !x.classList.contains('sb-bd-more') && !x.classList.contains('sb-bd-none'));
    while (m.scrollHeight > m.clientHeight + 1) {
      const ol = lists.filter((l) => removable(l).length).sort((a, b) => removable(b).length - removable(a).length)[0];
      if (!ol) break;
      const rows = removable(ol);
      rows[rows.length - 1].remove();
      cuts.set(ol, cuts.get(ol) + 1);
      let more = ol.querySelector('.sb-bd-more');
      if (!more) { ol.insertAdjacentHTML('beforeend', '<li class="sb-bd-more"></li>'); more = ol.querySelector('.sb-bd-more'); }
      more.textContent = '+' + cuts.get(ol);
    }
  }

  /** One language's list: heading + rows (place, emoji, name and a bar toward Genius, words over points). */
  _boardSection(lang, serverRows, max, live, voided, own, day, puzzle = '') {
    const code = myCode();
    // For fun (2026-11-01): that day's real board, plus this player's for-fun score as a row that takes no
    // place (no number, dashed, tagged). A real row of theirs (another phone) stays as it is.
    // `this.fun`, not the mode: a for-fun day whose answers were seen is look-only but still for fun.
    const fun = live && !!this.fun;
    const rows = shownRows(serverRows.filter((r) => !live || fun || r.code !== code), { me: code, voided, own, day, puzzle, now: bestNow() }).map((r) => ({ ...r, me: r.code === code }));
    if (fun) {
      const p = (() => { try { return loadProfile() || {}; } catch { return {}; } })();
      rows.push({ code: '', name: p.name || '', emoji: p.emoji || '', me: true, fun: true, words: this.found.size, points: this.score, rank: this.rank() });
    } else if (live) {
      const p = (() => { try { return loadProfile() || {}; } catch { return {}; } })();
      // Own-day numbers, the same ones every other phone shows for this row (never all-time totals: 2026-10-30,
      // Lili's phone counted next-day words and showed her 1st). The server's own-day verdict wins once it covers our post.
      const d = this._dayStats();
      const mine = serverRows.find((r) => r.code === code);
      const srv = mine && own && own[code] && own[code].use && Number(own[code].at) === Number(mine.at) ? own[code] : null;
      const fresh = !srv || d.dw !== (mine.dw | 0);   // a word since our last post: live until the server catches up
      const h = handAddFor('spellingbee', puzzle, code || '', bestNow());   // Matt's hand adds show on his own row too
      const base = fresh ? { words: d.dw, points: d.dp, rank: d.dr } : { words: srv.w | 0, points: srv.p | 0, rank: srv.r | 0 };
      rows.push({ code: code || '', name: p.name || '', emoji: p.emoji || '', me: true, ...base, words: base.words + h.words, points: base.points + h.points });
    }
    rows.sort((a, b) => b.points - a.points || b.words - a.words || (a.me ? -1 : b.me ? 1 : byPoints(a, b)));
    // Place by POINTS (ties share it; Matt, 2026-10-28), emoji, name (🧠/🐝 at Genius/Queen Bee) over a bar toward Genius, then words
    // over points (Matt, 2026-10-26: "I wanna see how many points they have too").
    const genius = rankThresholds(max || 1)[GENIUS] || 1;
    let place = 0;
    let k = 0;
    let prev = null;
    const li = rows.map((r) => {
      if (!r.fun) {
        k++;
        if (!prev || r.points !== prev.points || r.words !== prev.words) place = k;
        prev = r;
      }
      const pct = Math.max(4, Math.round(Math.min(1, r.points / genius) * 100));
      const crest = r.rank >= GENIUS ? crestOf(r.rank) : '';
      const tag = r.fun ? ` <span class="sb-fun-tag">${esc(t('fun_tag'))}</span>` : '';
      return `<li class="sb-bd-row${r.me ? ' is-me' : ''}${r.fun ? ' is-fun' : ''}" aria-label="${esc(`${r.fun ? t('fun_tag') : place + '.'} ${r.name || t('anon_player')}, ${t('rank_' + RANKS[r.rank].id)}, ${r.words} ${t('words_col')}, ${r.points} ${t('points_col')}`)}">
        <span class="sb-bd-pos${!r.fun && place <= 3 ? ' is-top' : ''}">${r.fun ? '' : place}</span>
        <span class="sb-bd-av" aria-hidden="true">${esc(r.emoji)}</span>
        <span class="sb-bd-mid"><span class="sb-bd-name">${r.fun ? `<span class="sb-bd-nm">${esc(r.name || t('anon_player'))}</span>${tag}` : esc(r.name || t('anon_player'))}</span>
          <span class="sb-bd-line"><span class="sb-bd-bar"><b style="width:${pct}%"></b></span><span class="sb-bd-crest" aria-hidden="true">${crest}</span></span></span>
        <span class="sb-bd-n"><span><b>${r.words}</b> <small>${esc(r.words === 1 ? t('word_1') : t('words_col'))}</small></span>
          <span class="sb-bd-pts"><b>${r.points}</b> <small>${esc(r.points === 1 ? t('point_1') : t('points_col'))}</small></span></span></li>`;
    }).join('') || '<li class="sb-bd-none">-</li>';
    return `<h3 class="sb-bd-lang">${esc(lang === 'es' ? 'Español' : 'English')}</h3><ol class="sb-board">${li}</ol>`;
  }

  /** The other language's board for the same date: its puzzle (its own file, fetched once), watched while
   *  this puzzle is on screen. A date before that language's first puzzle has no board. */
  _watchOther(lang) {
    const date = dateOfDay(this.data.epoch, this.n);
    const want = `${lang}:${dayKey(date)}`;
    if (this._other && this._other.want === want) return;
    if (this._other && this._other.stop) this._other.stop();
    const o = { want, rows: [], max: 0, key: '', flags: {}, own: {}, day: dayKey(date), stop: null };
    this._other = o;
    getData(lang).then((d) => {
      if (this._other !== o || this.disposed) return;
      const n = dayNumber(d.epoch, date);
      if (n < 0) return;
      const pz = puzzleAt(d, n);
      o.max = totalPoints(answersFor(d, pz), pz);
      o.key = pz.key;
      const repaint = () => { if (this._overlay && this._overlay.dataset.kind === 'board') this._openBoard(); };
      const offRows = watchDaily(pz.key, (rows) => { if (this._other !== o || this.disposed) return; o.rows = rows; repaint(); });
      const offFlags = watchFlags(pz.key, (f) => { if (this._other !== o || this.disposed) return; o.flags = f; repaint(); });
      const offOwn = watchOwn(pz.key, (v) => { if (this._other !== o || this.disposed) return; o.own = v; repaint(); });
      o.stop = () => { offRows(); offFlags(); offOwn(); };
    }).catch((err) => console.warn('[spelling-bee] other board', err));
  }

  _openRankings() {
    const th = rankThresholds(this.max);
    const ri = this.rank();
    const rows = RANKS.map((r, i) => {
      if (i === QUEEN && ri < QUEEN) return '';
      return `<li class="${i === ri ? 'is-now' : ''}"><span class="sb-rk-mark" aria-hidden="true">${i === ri ? '▶' : ''}</span><span class="sb-rk-name">${esc(t('rank_' + r.id))}</span><span class="sb-rk-pts">${th[i]}</span></li>`;
    }).join('');
    this._openOverlay('rankings', `${this._closeBtn()}<h2 class="gh-modal__title">${esc(t('rankings'))}</h2><ol class="sb-ranks">${rows}</ol>`);
  }

  _openHints() {
    const h = hintsFor(this.answers, this.found, this.puzzle);
    const head = `<tr><th></th>${h.lens.map((l) => `<th>${l}</th>`).join('')}<th>Σ</th></tr>`;
    const colSum = (l) => h.firsts.reduce((s, f) => s + h.grid[f][l], 0);
    const body = h.firsts.map((f) => {
      const cells = h.lens.map((l) => h.grid[f][l]);
      const sum = cells.reduce((a, b) => a + b, 0);
      return `<tr class="${f === this.puzzle.center ? 'is-center' : ''}"><th>${f.toUpperCase()}</th>${cells.map((c) => `<td>${c || '-'}</td>`).join('')}<td class="sb-sum">${sum || '-'}</td></tr>`;
    }).join('');
    const foot = `<tr class="sb-sumrow"><th>Σ</th>${h.lens.map((l) => `<td>${colSum(l) || '-'}</td>`).join('')}<td>${h.words}</td></tr>`;
    const two = h.two.map(([k, n]) => `<span>${k.toUpperCase()}-${n}</span>`).join('');
    this._openOverlay('hints', `${this._closeBtn()}<h2 class="gh-modal__title">${esc(t('hints'))}</h2>
      <p class="sb-hint-sum sb-fit">${esc(h.words === 1 ? t('words_1') : t('hint_words', { n: h.words }))} · ${esc(t(h.points === 1 ? 'hint_points_1' : 'hint_points', { n: h.points }))} · ${esc(t(h.pangrams === 1 ? 'hint_pangrams_1' : 'hint_pangrams', { n: h.pangrams }))}${h.perfect ? ' ' + esc(t('hint_perfect', { n: h.perfect })) : ''}</p>
      <table class="sb-grid"><thead>${head}</thead><tbody>${body}${foot}</tbody></table>
      <h3 class="sb-h3">${esc(t('hint_two'))}</h3><div class="sb-two">${two}</div>`);
  }

  _fmt(n, opts) {
    try { return new Intl.DateTimeFormat(getLang(), opts).format(dateOfDay(this.data.epoch, n)); } catch { return dayKey(dateOfDay(this.data.epoch, n)); }
  }

  /** Past puzzles: a month calendar, epoch to today. Tap a day to play it. */
  _openPast(ym) {
    const ep = this.data.epoch;
    const first = dateOfDay(ep, 0);
    const today = dateOfDay(ep, this.todayN);
    const lo = first.getFullYear() * 12 + first.getMonth();
    const hi = today.getFullYear() * 12 + today.getMonth();
    if (!Number.isInteger(ym)) { const d = dateOfDay(ep, this.n); ym = d.getFullYear() * 12 + d.getMonth(); }
    ym = Math.max(lo, Math.min(hi, ym));
    const y = Math.floor(ym / 12);
    const m = ym % 12;
    const n1 = dayNumber(ep, new Date(y, m, 1, 12));
    const days = new Date(y, m + 1, 0).getDate();
    const lead = new Date(y, m, 1).getDay();
    const save = loadSave();
    const fun = loadFun();
    const wk = [];
    for (let i = 0; i < 7; i++) {
      let w = '';
      try { w = new Intl.DateTimeFormat(getLang(), { weekday: 'narrow' }).format(new Date(2026, 9, 4 + i, 12)); } catch { w = 'SMTWTFS'[i]; }
      wk.push(`<span class="sb-cal-wk" aria-hidden="true">${esc(w)}</span>`);
    }
    const cells = [];
    const olds = [];
    for (let i = 0; i < lead; i++) cells.push('<span></span>');
    for (let d = 1; d <= days; d++) {
      const n = n1 + d - 1;
      if (n < 0 || n > this.todayN) { cells.push(`<span class="sb-cal-day is-off">${d}</span>`); continue; }
      const pz = puzzleAt(this.data, n);
      let pr = this._progress(save, pz);
      // A day played for fun: a dashed border (a shape, not only a colour) and its own progress.
      const fr = !pr && n !== this.todayN && isObj(fun.games[pz.key]) ? fun.games[pz.key] : null;
      if (fr) pr = this._progress({ games: { [pz.key]: { found: fr.found } } }, pz) || { ri: 0, mark: '' };
      const label = this._fmt(n, { weekday: 'long', month: 'long', day: 'numeric' }) + (pr ? ', ' + t('rank_' + RANKS[pr.ri].id) : '') + (fr ? ', ' + t('fun_tag') : '');
      const cls = `sb-cal-day${n === this.n && !this.old ? ' is-now' : ''}${n === this.todayN ? ' is-today' : ''}${fr ? ' is-fun' : ''}`;
      cells.push(`<button type="button" class="${cls}" data-day="${n}" aria-label="${esc(label)}"><span>${d}</span>${pr ? pr.mark : ''}</button>`);
      // A retired puzzle this player has words on: still shown and playable, under the grid.
      const old = this.data.retired[n];
      const po = old && this._progress(save, puzzleOf(old, this.data.lang));
      if (po) {
        const q = puzzleOf(old, this.data.lang);
        olds.push(`<button type="button" class="sb-cal-old${n === this.n && this.old ? ' is-now' : ''}" data-day="${n}" data-old="${esc(old)}" aria-label="${esc(this._fmt(n, { month: 'long', day: 'numeric' }) + ', ' + t('rank_' + RANKS[po.ri].id))}">
          <span class="sb-cal-old-d">${esc(this._fmt(n, { month: 'short', day: 'numeric' }))}</span>
          <span class="sb-yletters"><span class="is-center">${q.center.toUpperCase()}</span>${q.outer.map((c) => `<span>${c.toUpperCase()}</span>`).join('')}</span>${po.mark}</button>`);
      }
    }
    let title = '';
    try { title = new Intl.DateTimeFormat(getLang(), { month: 'long', year: 'numeric' }).format(new Date(y, m, 1, 12)); } catch { title = `${y}-${m + 1}`; }
    this._openOverlay('past', `${this._closeBtn()}
      <div class="sb-cal-head">
        <button type="button" class="sb-iconbtn" data-cal="${ym - 1}" aria-label="${esc(t('prev_month_aria'))}"${ym > lo ? '' : ' disabled'}>${ICON.back}</button>
        <h2 class="gh-modal__title sb-cal-title">${esc(title)}</h2>
        <button type="button" class="sb-iconbtn" data-cal="${ym + 1}" aria-label="${esc(t('next_month_aria'))}"${ym < hi ? '' : ' disabled'}>${ICON.fwd}</button>
      </div>
      <div class="sb-cal">${wk.join('')}${cells.join('')}</div>${olds.length ? `<div class="sb-cal-olds">${olds.join('')}</div>` : ''}`);
    this._overlay.addEventListener('click', (ev) => {
      const day = ev.target.closest('[data-day]');
      if (day) {
        this._closeOverlay();
        if (day.dataset.old) this._startDay(Number(day.dataset.day), day.dataset.old);
        else this._pickDay(Number(day.dataset.day));
        return;
      }
      const nav = ev.target.closest('[data-cal]');
      if (nav && !nav.disabled) this._openPast(Number(nav.dataset.cal));
    });
  }

  /** A puzzle's saved progress for the calendar: { ri, mark } or null if no words found. */
  _progress(save, p) {
    const r = save.games[p.key];
    const got = r && Array.isArray(r.found) ? r.found : [];
    if (!got.length) return null;
    const ans = answersFor(this.data, p);
    const set = new Set(ans);
    const ex = new Set(extrasFor(this.data, p));
    const gs = new Set(got);
    let sc = 0;
    for (const w of gs) if (set.has(w) || ex.has(w) || legal(w, p)) sc += scoreWord(w, p);
    const max = totalPoints(ans, p);
    let ri = rankIndex(sc, max, ans.every((w) => gs.has(w)));
    if (r.recorded && ri < GENIUS) ri = GENIUS;
    const g = rankThresholds(max)[GENIUS] || 1;
    const mark = ri >= GENIUS ? `<i class="sb-cal-mark">${crestOf(ri)}</i>`
      : `<i class="sb-cal-bar"><b style="width:${Math.max(8, Math.round(Math.min(1, sc / g) * 100))}%"></b></i>`;
    return { ri, mark };
  }

  /** Answers only for a day the SERVER says is over (2026-10-29: a phone set a day ahead showed the real
   *  today's answers). No connection on this page yet = no answers (a cached clock gap could be stale). */
  async _openYesterday() {
    const n = this.n;
    const now = liveNow() != null ? liveNow() : await whenLive(3000);
    if (this.disposed || !this.data || n !== this.n) return;
    const why = answersShown(this.data.epoch, n, now == null ? NaN : now);
    if (why !== 'ok') { this._toast(t(why), 'is-bad'); return; }
    const p = puzzleAt(this.data, n - 1);
    // The server stamps the moment this player saw those answers BEFORE they show (2026-10-29): a
    // phone moved to a time zone a day ahead sees the Americas' today as "yesterday", and from then
    // on no word for that puzzle counts (js/bee-fairplay.js answersSeenAt).
    const sent = await logConfirmed(p.key, 'answers', { r: `day ${n - 1}` });
    if (this.disposed || !this.data || n !== this.n) return;
    if (!sent) { this._toast(t('need_net'), 'is-bad'); return; }
    const ans = answersFor(this.data, p);
    const save = loadSave();
    const r = save.games[p.key];
    const got = new Set(r && Array.isArray(r.found) ? r.found : []);
    const letters = `<div class="sb-yletters" aria-label="${esc([p.center, ...p.outer].join(' ').toUpperCase())}"><span class="is-center">${p.center.toUpperCase()}</span>${p.outer.map((c) => `<span>${c.toUpperCase()}</span>`).join('')}</div>`;
    const list = ans.map((w) => `<li class="${isPangram(w, p) ? 'is-pangram' : ''}${got.has(w) ? ' is-got' : ''}">${got.has(w) ? '<span class="sb-tick" aria-hidden="true">✓</span>' : ''}${esc(this._show(w))}${isPangram(w, p) ? ' <span aria-hidden="true">★</span>' : ''}</li>`).join('');
    this._openOverlay('yesterday', `${this._closeBtn()}<h2 class="gh-modal__title">${esc(t('yesterday'))}</h2>${letters}<ul class="sb-ylist">${list}</ul>`);
    // No scrolling: up to ~90 words, so more columns, then smaller type (11px floor), until it fits.
    const m = this._overlay.querySelector('.gh-modal');
    const ul = this._overlay.querySelector('.sb-ylist');
    for (const [cols, fs] of [[2, 14], [3, 14], [3, 13], [3, 12], [4, 12], [4, 11]]) {
      ul.style.columnCount = String(cols);
      ul.style.fontSize = fs + 'px';
      if (m.scrollHeight <= m.clientHeight + 1) break;
    }
  }

  // --- past days: look-only and for fun (Matt, 2026-11-01) ---------------------------------------

  /** A past day you played, or whose answers you chose to see: the board, the score, and two rows that
   *  open every answer and every bonus word, yours ticked. Nothing can be typed. The trophy (that day's
   *  board) stays (2026-11-03: the 11-01 look-only screen dropped it, so Lili could not see past days' scores). */
  _renderReview() {
    const sc = this.score;
    const ri = this.rank();
    const bonus = this._bonusList();
    const gotA = this.answers.filter((w) => this.found.has(w)).length;
    const gotB = bonus.filter((w) => this.found.has(w)).length;
    const tag = this.fun ? ` <span class="sb-fun-tag">${esc(t('fun_tag'))}</span>` : '';
    this.root.innerHTML = `
      <div class="sb-hud">
        <span class="sb-hud-fill"></span>
        <button type="button" class="sb-langbtn" data-act="lang" aria-label="${esc(t('lang_aria'))}">${this.data.lang === 'es' ? 'ES' : 'EN'}</button>
        <button type="button" class="sb-iconbtn" data-act="past" aria-label="${esc(t('past_aria'))}">${ICON.past}</button>
        <button type="button" class="sb-iconbtn" data-act="board" aria-label="${esc(t('board_aria'))}">${ICON.rankings}</button>
        <button type="button" class="sb-iconbtn" data-act="help" aria-label="${esc(t('help_aria'))}">${ICON.help}</button>
      </div>
      <div class="sb-review">
        <p class="sb-rv-date">${esc(this._fmt(this.n, { weekday: 'long', month: 'long', day: 'numeric' }))}${tag}</p>
        <div class="sb-rv-rank"><b>${esc(t('rank_' + RANKS[ri].id))}</b><span>${sc} / ${this.max}</span></div>
        <div class="sb-msg" data-role="msg" aria-live="polite"></div>
        <div class="sb-hivewrap">
          <svg class="sb-hive is-static" data-role="hive" viewBox="-134 -140 268 280" role="img" aria-label="${esc([this.puzzle.center, ...this.puzzle.outer].join(' ').toUpperCase())}">
            ${SPOTS.map(([x, y], i) => `<g class="sb-cell${i === 0 ? ' is-center' : ''}" transform="translate(${x} ${y})">
              <g class="sb-cell-in"><polygon points="${HEX}"/><text x="0" y="2" text-anchor="middle" dominant-baseline="central"></text></g></g>`).join('')}
          </svg>
        </div>
        <div class="sb-rv-rows">
          <button type="button" class="sb-rv-row" data-act="rv-words"><span>${esc(t('words_title'))}</span><span class="sb-rv-n">${gotA} / ${this.answers.length}</span>${ICON.fwd}</button>
          <button type="button" class="sb-rv-row" data-act="rv-bonus"><span>${esc(t('bonus_title'))}</span><span class="sb-rv-n">${gotB} / ${bonus.length}</span>${ICON.fwd}</button>
        </div>
      </div>`;
    this.el = {
      msg: this.root.querySelector('[data-role="msg"]'),
      hive: this.root.querySelector('[data-role="hive"]'),
      cells: [...this.root.querySelectorAll('.sb-cell')],
    };
    if (!this._onClick) {
      this._onClick = (ev) => this._handleClick(ev);
      this.root.addEventListener('click', this._onClick);
      this._onDown = (ev) => this._handleDown(ev);
      this.root.addEventListener('pointerdown', this._onDown);
    }
    this._paintLetters();
  }

  /** Every bonus word of the puzzle, plus any word this player found that is in neither list today
   *  (found under an older, bigger list: it still counts, `legal`). Alphabetical. */
  _bonusList() {
    const set = new Set(this.extraSet);
    for (const w of this.found) if (!this.answerSet.has(w)) set.add(w);
    return [...set].sort();
  }

  /** Words or Bonus: every word, yours ticked. The answers show only once the SERVER says the day is
   *  over, and only after the server has the `answers` stamp (as Yesterday's Answers, 2026-10-29). */
  async _openList(kind) {
    const n = this.n;
    const key = this.puzzle.key;
    const stale = () => this.disposed || !this.puzzle || this.puzzle.key !== key || this.n !== n;
    const now = liveNow() != null ? liveNow() : await whenLive(3000);
    if (stale()) return;
    const why = answersShown(this.data.epoch, n + 1, now == null ? NaN : now);
    if (why !== 'ok') { this._toast(t(why), 'is-bad'); return; }
    if (!this._answersSent || this._answersSent !== key) {
      const sent = await logConfirmed(key, 'answers', { r: `day ${n}` });
      if (stale()) return;
      if (!sent) { this._toast(t('need_net'), 'is-bad'); return; }
      this._answersSent = key;
    }
    const p = this.puzzle;
    const words = kind === 'bonus' ? this._bonusList() : this.answers;
    const got = words.filter((w) => this.found.has(w)).length;
    const letters = `<div class="sb-yletters sb-rv-letters" aria-hidden="true"><span class="is-center">${p.center.toUpperCase()}</span>${p.outer.map((c) => `<span>${c.toUpperCase()}</span>`).join('')}</div>`;
    const list = words.map((w) => {
      const has = this.found.has(w);
      const pg = kind !== 'bonus' && isPangram(w, p);
      return `<li class="${has ? 'is-got' : 'is-miss'}${pg ? ' is-pangram' : ''}"><span class="sb-tick" aria-hidden="true">${has ? '✓' : ''}</span>${esc(this._show(w))}${pg ? ' <span aria-hidden="true">★</span>' : ''}</li>`;
    }).join('') || '<li class="is-miss">-</li>';
    this._openOverlay('list', `${this._closeBtn()}<h2 class="gh-modal__title">${esc(t(kind === 'bonus' ? 'bonus_title' : 'words_title'))} <span class="sb-rv-n">${got} / ${words.length}</span></h2>${letters}<ul class="sb-ylist sb-rv-list${words.length > 24 ? ' is-3' : ''}">${list}</ul>`);
  }

  /** A past day never played: play it for fun, or see its answers. */
  _askFun(n) {
    this._openOverlay('fun', `${this._closeBtn()}<h2 class="gh-modal__title sb-fit">${esc(this._fmt(n, { weekday: 'long', month: 'long', day: 'numeric' }))}</h2>
      <p class="sb-ask-line">${esc(t('fun_line'))}</p>
      <div class="gh-modal__actions sb-ask-btns">
        <button type="button" class="gh-btn gh-btn--primary gh-btn--block" data-fun="play">${esc(t('play'))}</button>
        <button type="button" class="gh-btn gh-btn--block" data-fun="reveal">${esc(t('see_answers'))}</button>
      </div>`);
    this._overlay.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-fun]');
      if (!b) return;
      this._closeOverlay();
      this._startDay(n, undefined, b.dataset.fun);
    });
  }

  /** For fun, the eye: see the answers, and the puzzle ends (look-only from then on). */
  _askReveal() {
    this._openOverlay('reveal', `${this._closeBtn()}<h2 class="gh-modal__title">${esc(t('reveal_q'))}</h2>
      <p class="sb-ask-line">${esc(t('reveal_line'))}</p>
      <div class="gh-modal__actions sb-ask-btns">
        <button type="button" class="gh-btn gh-btn--primary gh-btn--block" data-rv="yes">${esc(t('see_answers'))}</button>
        <button type="button" class="gh-btn gh-btn--block" data-ov="close">${esc(t('keep_playing'))}</button>
      </div>`);
    this._overlay.querySelector('[data-rv="yes"]').addEventListener('click', () => {
      if (!this.fun || !this.rec) return;
      this._closeOverlay();
      this._startDay(this.n, undefined, 'reveal');
    });
  }

  /** A calendar tap: today plays; a past day you played, or already started or revealed for fun, opens;
   *  any other past day asks first (for fun, or the answers). */
  _pickDay(n, old) {
    if (old || n === this.todayN) { this._startDay(n, old); return; }
    const key = puzzleAt(this.data, n).key;
    if (playedReal(loadSave(), key) || isObj(loadFun().games[key])) { this._startDay(n); return; }
    this._askFun(n);
  }

  /** Fewest words (Matt, 2026-10-26: "Too. Many. Words."): the hive, then four short lines. */
  _openHelp() {
    const mini = SPOTS.map(([x, y], i) => `<g transform="translate(${x} ${y})"><polygon points="${HEX}" class="${i === 0 ? 'is-center' : ''}"/><text x="0" y="2" text-anchor="middle" dominant-baseline="central">${'ATBLERC'[i]}</text></g>`).join('');
    this._openOverlay('help', `${this._closeBtn()}<h2 class="gh-modal__title">${esc(t('howto'))}</h2>
      <svg class="sb-help-hive" viewBox="-134 -140 268 280" aria-hidden="true">${mini}</svg>
      <p class="sb-fit">${esc(t('howto_rule'))}</p>
      <p class="sb-fit">${esc(t('howto_points'))}</p>
      <p class="sb-fit">${esc(t('howto_pangram'))}</p>
      <p class="sb-fit"><i>${esc(t('howto_bonus_word'))}</i> ${esc(t('howto_bonus'))}</p>`);
  }


  // --- layout ----------------------------------------------------------------------------------

  /** Immersive in the hub: the root takes the whole screen and the HUD sits beside the hub's
   *  floating back button (murdoku's measured approach). */
  _positionRoot() {
    if (!this.root || !this.container) return;
    const r = this.container.getBoundingClientRect();
    const vh = window.innerHeight || 0;
    if (!vh) return;
    this.root.style.left = Math.round(r.left) + 'px';
    this.root.style.width = Math.round(r.width || window.innerWidth || 0) + 'px';
    const back = document.querySelector('.hub-top-immersive .hub-back');
    const b = back && back.getBoundingClientRect();
    if (b && b.width && b.height) {
      // Full bleed, like the NYT page: the hub's side margins would show as strips of its colour.
      this.root.classList.add('is-immersive');
      this.root.style.left = '0px';
      this.root.style.width = (document.documentElement.clientWidth || window.innerWidth) + 'px';
      this.root.style.top = '0px';
      this.root.style.height = Math.max(300, Math.round(vh)) + 'px';
      this.root.style.setProperty('--sb-top', Math.max(0, Math.round(b.top + (b.height - 44) / 2)) + 'px');
      return;
    }
    this.root.classList.remove('is-immersive');
    this.root.style.top = Math.round(Math.max(0, r.top)) + 'px';
    this.root.style.height = Math.max(300, Math.round(vh - Math.max(0, r.top))) + 'px';
  }

  destroy() {
    if (this.puzzle) { this._log('close'); flushLog(); }
    this.disposed = true;
    if (this._postT) { clearTimeout(this._postT); this._post(); }   // a word found just before leaving still reaches the board
    if (this._stopBoard) this._stopBoard();
    if (this._stopFlags) this._stopFlags();
    if (this._stopOwn) this._stopOwn();
    if (this._offLive) this._offLive();
    if (this._other && this._other.stop) this._other.stop();
    if (this._offLang) this._offLang();
    try { if (window.__sbTest && window.__sbTest.ui === this) delete window.__sbTest; } catch { /* ignore */ }
    document.removeEventListener('keydown', this._onKey);
    document.removeEventListener('visibilitychange', this._onVis);
    clearInterval(this._dayTimer);
    clearTimeout(this._toastT);
    for (const id of this._timers) clearTimeout(id);
    this._timers.clear();
    if (this._offResize) this._offResize();
    if (this.root && this._onClick) {
      this.root.removeEventListener('click', this._onClick);
      this.root.removeEventListener('pointerdown', this._onDown);
    }
    this._closeOverlay();
    this.container.innerHTML = '';
  }
}

export function init(container) {
  if (instance) { try { instance.destroy(); } catch { /* ignore */ } }
  instance = new SpellingBee(container);
  instance.mount();
  return instance;
}

export function destroy() {
  if (!instance) return;
  try { instance.destroy(); } finally { instance = null; }
}

/** Always false: every found word is saved the moment it is found, so leaving loses nothing. */
export function isInProgress() { return false; }

export default { init, destroy, isInProgress };

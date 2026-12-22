// contexto/js/ui.js - the DOM shell for Contexto (docs/BUILDING-A-GAME.md, "The module contract").
// The rules and the word model live in engine.js; nothing here decides anything about ranking.
//
// isInProgress() RETURNS FALSE, DELIBERATELY. The save is written after every guess and every
// hint (root CLAUDE.md's second isInProgress() meaning, the Sudoku/Nuts & Bolts class): leaving
// mid-puzzle is lossless, so the hub has nothing to warn about.
import '../../js/theme.js';   // side effect: stamps .gh-dark so this screen themes standalone too
import { loadProfile } from '../../js/profile-store.js';
import { onViewportResize } from '../../js/viewport.js';
import { makeT, onLangChange, getLang } from '../../js/i18n.js';
import { recordContexto, withMode, contextoMedal, backfillContextoMedals, activeCode } from '../../js/game-stats.js';
import { appendPlayLog } from '../../js/play-log-queue.js';
import { liveNow, startServerTime } from '../../js/server-time.js';
import { loadModel, SEALED_FROM, puzzleNumber, hintRank, band, logSummary } from './engine.js';
import STRINGS from './strings.js';

const t = makeT(STRINGS);
/** "1 guess", not "1 guesses": the _1 key when n is exactly one. */
const countText = (key, n) => (n === 1 ? t(key + '_1') : t(key, { n }));
const SETTINGS_KEY = 'gamehub.contexto.v1';
const SAVE_KEY = 'gamehub.contexto.save.v1';
const WORD_LANGS = ['en', 'es'];
const CLOSEST_PER_PAGE = 10;
const CLOSEST_MAX_RANK = 100;
const LIST_MORE_H = 50; // px reserved for the "+N more" button (44px tap target + margin) once truncation kicks in
const ALL_PER_PAGE = 10;

const esc = (str) => String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// --- settings + save (localStorage) -----------------------------------------------------------

function loadSettings() {
  try {
    const v = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {};
    return { v: 1, lang: WORD_LANGS.includes(v.lang) ? v.lang : null };
  } catch { return { v: 1, lang: null }; }
}
function saveSettings(lang) {
  const next = { v: 1, lang };
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(next)); } catch (err) { console.error('[contexto] settings', err); }
  return next;
}

function loadSave() {
  try {
    const v = JSON.parse(localStorage.getItem(SAVE_KEY) || '{}') || {};
    return { v: 1, games: (v.games && typeof v.games === 'object') ? v.games : {} };
  } catch { return { v: 1, games: {} }; }
}
function writeSave(save) {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch (err) { console.error('[contexto] save', err); }
}
const gameKey = (lang, word) => `${lang}:${word}`;

// --- model cache (per session; avoids re-fetching ~3.7MB on every hub navigation) --------------

const MODEL_CACHE = new Map();
function loadModelCached(lang) {
  if (!MODEL_CACHE.has(lang)) {
    MODEL_CACHE.set(lang, loadModel(lang).catch((err) => { MODEL_CACHE.delete(lang); throw err; }));
  }
  return MODEL_CACHE.get(lang);
}

// --- sealed days (2026-12-22): each day's word comes from the server that day, then stays on the phone ------------

const DAYS_KEY = 'gamehub.contexto.days.v1';   // { <lang>: { <n>: <index> } }
/** Give `model` the word of every sealed puzzle up to `n`. Reads the server only when this phone lacks one (once a
 *  day). Throws when puzzle `n` itself cannot be had (offline, or its day has not started). */
async function ensureDays(model, lang, n) {
  if (n < SEALED_FROM || model.secretFor(n) !== undefined) return;
  let all = {};
  try { all = JSON.parse(localStorage.getItem(DAYS_KEY) || '{}') || {}; } catch { all = {}; }
  model.setDays(all[lang]);
  if (model.secretFor(n) !== undefined) return;
  const read = (async () => {
    const { getStatsApp } = await import('../../js/firebase-boot.js');
    const boot = await getStatsApp();
    if (!boot) throw new Error('no connection');
    const snap = await boot.api.get(boot.api.ref(boot.db, `contextoDays/${lang}`));
    return snap && snap.exists() ? snap.val() : {};
  })();
  const got = await Promise.race([read, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 10000))]);
  const mine = { ...(all[lang] || {}) };
  for (const [k, v] of Object.entries(got || {})) if (Number.isInteger(v)) mine[k] = v;
  model.setDays(mine);
  try { localStorage.setItem(DAYS_KEY, JSON.stringify({ ...all, [lang]: mine })); } catch (err) { console.error('[contexto] days', err); }
  if (model.secretFor(n) === undefined) throw new Error('puzzle ' + n + ' is not published yet');
}

// --- pure-ish helpers over a loaded model + save -----------------------------------------------

/** { status: 'new'|'progress'|'solved'|'gave', guesses } for puzzle n under this word-lang. */
function puzzleStatus(model, lang, save, n) {
  const secret = model.secretFor(n);
  if (secret === undefined) return { status: 'new' };   // a sealed day not read yet
  const word = model.words[secret];
  const rec = save.games[gameKey(lang, word)];
  if (!rec || !rec.guesses || !rec.guesses.length) return { status: 'new' };
  if (rec.done === 'won') return { status: 'solved', guesses: rec.guesses.filter((g) => !g.hint).length };
  if (rec.done === 'gave') return { status: 'gave' };
  return { status: 'progress', guesses: rec.guesses.length };
}

function nextUnplayedEarlier(model, lang, save, fromN) {
  for (let n = fromN - 1; n >= 1; n--) if (puzzleStatus(model, lang, save, n).status === 'new') return n;
  return null;
}

function randomUnfinished(model, lang, save, uptoN) {
  const pool = [];
  for (let n = 1; n <= uptoN; n++) {
    const s = puzzleStatus(model, lang, save, n).status;
    if (s === 'new' || s === 'progress') pool.push(n);
  }
  if (!pool.length) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

/** Bar width on a log scale: closer ranks (small numbers) fill more of the bar. */
function barPct(rank, size) {
  if (!rank || rank <= 1) return 100;
  const pct = (1 - Math.log(rank) / Math.log(Math.max(2, size))) * 100;
  return Math.max(4, Math.min(100, pct));
}

// Band colors live in contexto.css as --ct-<band>-bar / --ct-<band>-mark (light and dark), so a
// theme switch recolors everything. Blue / yellow / gray (Matt, 2026-09-28, option "1" of the
// color mockup): blue-vs-yellow is the contrast red/green colorblind eyes keep, and gray differs
// from both in lightness. The old teal/yellow/vermilion at 13% strength was hard for him to see.

/** Shape marker per closeness band - never color alone (root CLAUDE.md, colorblind rule).
 *  `cls` defaults to `ct-shape`, which is sized by CSS (real DOM guess rows, where 1 CSS px is 1
 *  screen px). Pass `cls: ''` for a shape nested inside ANOTHER svg's own viewBox (the how-to
 *  diagram): a CSS pixel size on a nested <svg> element is resolved against the ANCESTOR svg's
 *  scale factor, not its local viewBox units, which mismatched and made the diagram's markers
 *  overlap the row above/below - explicit width/height attributes (local viewBox units) are what
 *  a nested <svg> needs instead, and CSS would win over them if the class stayed applied. */
function bandShapeSVG(b, cls = 'ct-shape', size = 16) {
  if (b !== 'close' && b !== 'near') b = 'far';
  const c = `style="fill:var(--ct-${b}-mark)"`;
  const clsAttr = cls ? ` class="${cls}"` : '';
  const sizeAttr = cls ? '' : ` width="${size}" height="${size}"`;
  if (b === 'close') return `<svg${clsAttr}${sizeAttr} viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1 L15 8 L8 15 L1 8 Z" ${c}/></svg>`;
  if (b === 'near') return `<svg${clsAttr}${sizeAttr} viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" ${c}/></svg>`;
  return `<svg${clsAttr}${sizeAttr} viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="1.5" ${c}/></svg>`;
}

const ICON_HINT = '<svg class="ct-hicon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 0 1 4.6 1.4c0 1.6-2.1 1.9-2.1 3.6"/><path d="M12 17.5v.01"/></svg>';
const ICON_HELP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M9.3 9.2a2.7 2.7 0 0 1 5.1 1.3c0 1.8-2.4 2.1-2.4 4"/><path d="M12 17.6v.01"/></svg>';
const ICON_BOOK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H12v18H6.5A2.5 2.5 0 0 1 4 18.5z"/><path d="M20 5.5A2.5 2.5 0 0 0 17.5 3H12v18h5.5a2.5 2.5 0 0 0 2.5-2.5z"/></svg>';

class ContextoUI {
  constructor(container) {
    this.container = container;
    this._dead = false;
    this.profile = (() => { try { return loadProfile(); } catch { return null; } })();
    this.settings = loadSettings();
    this.lang = this.settings.lang || getLang();
    if (!this.settings.lang) this.settings = saveSettings(this.lang);
    this.save = loadSave();
    // Medals arrived 2026-09-29, after solves had already been recorded. This device's save still
    // knows each finished puzzle's hints, so hand the counts over ONCE (game-stats guards the
    // "once" with ct.medalsV and caps it at the hint solves the store actually holds).
    try {
      const counts = { silver: 0, bronze: 0 };
      for (const k in this.save.games) {
        const g = this.save.games[k];
        if (!g || g.done !== 'won' || !g.recorded || !Array.isArray(g.guesses)) continue;
        const m = contextoMedal(g.guesses.filter((x) => x && x.hint).length);
        if (m === 'silver') counts.silver++; else if (m === 'bronze') counts.bronze++;
      }
      backfillContextoMedals(counts);
    } catch (err) { console.error('[contexto] medal carry-forward', err); }
    this.model = null;
    this.screen = 'loading'; // 'loading' | 'error' | 'play'
    this._overlay = null; // 'howto' | 'previous' | 'result' | 'giveup' | null
    this._msg = '';
    this._lastGuess = null;
    this._prevViewedN = null;

    this._onOnline = () => { if (this.screen === 'error') this._loadModel(); };
    window.addEventListener('online', this._onOnline);
    // Leaving the app and coming back is logged too (another app, another tab).
    this._onVis = () => { if (this.screen === 'play') this._log(document.visibilityState === 'hidden' ? 'hidden' : 'visible'); };
    document.addEventListener('visibilitychange', this._onVis);

    this.renderShell();
    this._loadModel();
  }

  // --- loading / error -------------------------------------------------------------------------

  async _loadModel() {
    this.screen = 'loading';
    this.renderShell();
    try {
      this.model = await loadModelCached(this.lang);
      await ensureDays(this.model, this.lang, puzzleNumber(new Date()));
    } catch (err) {
      if (this._dead) return;
      console.error('[contexto] model load failed', err);
      this.screen = 'error';
      this.renderShell();
      return;
    }
    if (this._dead) return;
    await this._restoreHistory();
    if (this._dead) return;
    this._enterPuzzle(puzzleNumber(new Date()));
  }

  /** Put back puzzles this phone's save lost (2026-11-09, Matt re-added the app: "make sure everything
   *  is restored"). Every puzzle in every phone's save is copied to ctHistory/<CODE>/<device>/<lang>-<n>
   *  (js/contexto-history.js), readable by admin devices only, so this works on Matt's phones and is a
   *  quiet no-op elsewhere. Once per storage per language (`gamehub.contexto.restored.v1`); a puzzle is
   *  added only where the save has fewer guesses, with its `recorded` flag, so nothing counts twice.
   *  Waits at most 3 s. Additive only. */
  async _restoreHistory() {
    const STAMP = 'gamehub.contexto.restored.v1';
    let st = {};
    try { st = JSON.parse(localStorage.getItem(STAMP) || '{}') || {}; } catch { st = {}; }
    const code = activeCode();
    if (st[this.lang] || !code) return;
    const work = (async () => {
      const { getStatsApp } = await import('../../js/firebase-boot.js');
      const boot = await getStatsApp();
      if (!boot) return false;
      let all = null;
      try { const snap = await boot.api.get(boot.api.ref(boot.db, `ctHistory/${code}`)); all = snap && snap.exists() ? snap.val() : {}; }
      catch { return true; }   // not an admin device: nothing readable, nothing to do
      let added = 0;
      for (const dev of Object.values(all || {})) {
        for (const row of Object.values(dev || {})) {
          if (!row || row.l !== this.lang || !(row.n >= 0) || !Array.isArray(row.g) || !row.g.length) continue;
          const word = this.model.words[this.model.secretFor(row.n)];
          if (!word) continue;
          const k = gameKey(this.lang, word);
          const cur = this.save.games[k];
          if (cur && Array.isArray(cur.guesses) && cur.guesses.length >= row.g.length) continue;
          this.save.games[k] = {
            ...(cur || {}), n: row.n,
            guesses: row.g.filter((x) => x && typeof x.w === 'string').map((x) => ({ w: x.w, hint: !!x.h })),
            done: row.d === 'won' || row.d === 'gave' ? row.d : ((cur && cur.done) || null),
            recorded: !!row.r || !!(cur && cur.recorded),
          };
          added++;
        }
      }
      if (added) { writeSave(this.save); console.info(`[contexto] restored ${added} puzzle(s) from the server`); }
      return true;
    })();
    let done = false;
    try { done = await Promise.race([work, new Promise((r) => setTimeout(() => r(false), 3000))]); }
    catch (err) { console.warn('[contexto] history restore', err); }
    if (done) {
      st[this.lang] = Date.now();
      try { localStorage.setItem(STAMP, JSON.stringify(st)); } catch { /* runs again next open */ }
    }
  }

  _switchLang() {
    const next = this.lang === 'en' ? 'es' : 'en';
    this.lang = next;
    this.settings = saveSettings(next);
    const n = this.n || puzzleNumber(new Date());
    this.screen = 'loading';
    this.renderShell();
    loadModelCached(next).then(async (model) => { await ensureDays(model, next, n); return model; }).then((model) => {
      if (this._dead) return;
      this.model = model;
      this._enterPuzzle(n);
    }).catch((err) => {
      if (this._dead) return;
      console.error('[contexto] model load failed', err);
      this.screen = 'error';
      this.renderShell();
    });
  }

  // --- entering a puzzle -------------------------------------------------------------------------

  _enterPuzzle(n) {
    if (this.model.secretFor(n) === undefined) {   // a new day began while the game was open
      const lang = this.lang;
      this.screen = 'loading';
      this.renderShell();
      ensureDays(this.model, lang, n).then(() => { if (!this._dead && this.lang === lang) this._enterPuzzle(n); }).catch((err) => {
        if (this._dead || this.lang !== lang) return;
        console.error('[contexto] day load failed', err);
        this.screen = 'error';
        this.renderShell();
      });
      return;
    }
    try { startServerTime(); } catch { /* the Daily board needs the server's clock by the finish */ }
    this.n = n;
    this.secret = this.model.secretFor(n);
    this.word = this.model.words[this.secret];
    this.key = gameKey(this.lang, this.word);
    if (!this.save.games[this.key]) this.save.games[this.key] = { n, guesses: [], done: null, recorded: false };
    this.rec = this.save.games[this.key];
    this.rec.n = n;
    writeSave(this.save);
    this._log('open', null, this.rec.done || (this.rec.guesses.length ? 'resume' : 'new'));
    // A puzzle finished but not yet recorded (the app closed during the check): record it now.
    if (this.rec.done && !this.rec.recorded) this._recordFinished(this.rec, this.lang, this._k());
    else if (!this.rec.done) this._syncRemote();
    this._msg = '';
    this._lastGuess = null;
    this.screen = 'play';
    this._overlay = null;
    this.renderShell();
  }

  // --- guess mechanics -------------------------------------------------------------------------

  _rankedGuesses() {
    return this.rec.guesses.map((g) => {
      const idx = this.model.lookup(g.w);
      const rank = idx >= 0 ? this.model.rankOf(this.secret, idx) : null;
      return { w: g.w, hint: !!g.hint, rank };
    });
  }

  _bestRank() {
    let best = 0;
    for (const g of this._rankedGuesses()) if (g.rank != null && (!best || g.rank < best)) best = g.rank;
    return best;
  }

  _takenRanks() {
    const s = new Set();
    for (const g of this._rankedGuesses()) if (g.rank != null) s.add(g.rank);
    return s;
  }

  _persist() { writeSave(this.save); }

  /** THE PLAY LOG (2026-10-28, js/play-log-queue.js): every guess, hint and give-up with its time and
   *  rank, for playLog/<CODE> (admins, and this player's own phones). Puzzle key 'en-31'. Never throws. */
  _log(e, w, r) {
    // PRIVATE play log only (2026-11-25): every guess, hint and give-up typed on THIS screen since it opened, with the
    // ms since then, sent in the result's own log (`x.sess`, js/trip-wires/contexto.js). Never saved.
    try {
      if (e === 'guess' || e === 'hint' || e === 'giveup') {
        const k = this._k();
        if (!this._sess || this._sess.k !== k) this._sess = { k, t0: Date.now(), ev: [], cut: 0 };
        if (this._sess.ev.length < 400) this._sess.ev.push([e === 'giveup' ? 'q' : e.charAt(0), w == null ? null : String(w).slice(0, 40), r == null ? null : r, Date.now() - this._sess.t0]);
        else this._sess.cut++;
      }
    } catch { /* private log only */ }
    return appendPlayLog(activeCode(), { g: 'contexto', e, k: this._k(), w: w == null ? null : w, r: r == null ? null : r });
  }
  _k() { return this.n ? `${this.lang}-${this.n}` : null; }

  /** THIS PUZZLE ON THE PLAYER'S OTHER PHONES AND BROWSERS (2026-10-28, integrity; Matt: "All holes
   *  like this MUST be fixed"). The save is per phone storage, so a hint or a give-up in Safari, or a
   *  solve on a second phone, used to be invisible here: hint in one place, then solve hint-free in
   *  another for a gold, or solve twice. The play log is per PLAYER CODE; its hint/giveup/win rows are
   *  read back from ctSync/<CODE> (the server's copy; the play log is admin-only since 2026-11-16):
   *  { hints, gave, won } (engine.js logSummary: `opts.exclude` = this phone's own finishing entry,
   *  which is sent first so the server's time orders it), or null offline / no code (4 s at most). */
  async _remote(k, opts = {}) {
    const code = activeCode();
    if (!code || !k) return null;
    try {
      const [{ getStatsApp }, { ensureAuthClaim }] = await Promise.all([import('../../js/firebase-boot.js'), import('../../js/messages.js')]);
      const work = (async () => {
        const boot = await getStatsApp();
        if (!boot || !(await ensureAuthClaim(boot))) return null;
        const { api, db } = boot;
        if (opts.exclude) { try { await (await import('../../js/play-log.js')).flushPlayLog(); } catch { /* sent later */ } }
        // ctSync/<CODE> (2026-11-16): the server's copy of this player's hint/giveup/win entries (the play
        // log itself is admin-only now). The copy lands a moment after the send, so when this phone's own
        // finishing entry is not there yet, it is read once more 1.5 s later (inside the 4 s limit).
        const read = async () => {
          const snap = await api.get(api.query(api.ref(db, `ctSync/${code}`), api.orderByChild('k'), api.equalTo(k)));
          const val = (snap && snap.val()) || {};
          return Object.keys(val).map((id) => ({ ...val[id], id }));
        };
        let rows = await read();
        if (opts.exclude && !rows.some((x) => x.id === opts.exclude)) { await new Promise((r) => setTimeout(r, 1500)); rows = await read(); }
        return logSummary(rows, k, opts);
      })();
      return await Promise.race([work, new Promise((r) => setTimeout(() => r(null), 4000))]);
    } catch (err) { console.warn('[contexto] could not read this puzzle on other phones', err); return null; }
  }

  /** At open: hints taken elsewhere count here too (`rec.rh`); a puzzle given up or solved elsewhere
   *  is finished here, and is never recorded a second time. */
  _syncRemote() {
    const k = this._k(), rec = this.rec;
    this._remote(k).then((r) => {
      if (!r || this._dead || this._k() !== k || this.rec !== rec) return;
      if (r.hints > (rec.rh | 0)) rec.rh = r.hints;
      if (!rec.done && (r.won || r.gave)) {
        rec.done = r.won ? 'won' : 'gave';
        rec.recorded = true;           // counted (or given up) on the other phone, never again here
        rec.elsewhere = true;
        this._persist();
        this._overlay = 'result';
        this.renderShell();
        return;
      }
      this._persist();
    });
  }

  submitGuess(raw) {
    const text = String(raw || '').trim();
    if (!text || !this.model) return;
    // A finished puzzle takes no more guesses (2026-12-12): typing the answer shown by a give-up used to log a
    // "win" and turn the save's give-up into a win. It shows the result instead.
    if (this.rec.done) { this.openResult(); return; }
    const idx = this.model.lookup(text);
    if (idx < 0) { this._log('guess', text.slice(0, 40), 'unknown'); this._msg = t('msg_unknown', { word: text }); this._refreshPlay(); return; }
    const canon = this.model.words[idx];
    if (this.rec.guesses.some((g) => g.w === canon)) { this._log('guess', canon, 'again'); this._msg = t('msg_already', { word: canon }); this._refreshPlay(); return; }
    const inflected = text.toLowerCase() !== canon;
    this.rec.guesses.push({ w: canon, hint: false });
    this._lastGuess = canon;
    this._msg = inflected ? t('msg_inflected', { input: text, word: canon }) : '';
    this._persist();
    const rank = this.model.rankOf(this.secret, idx);
    this._log('guess', canon, rank);
    if (rank === 1) { this._finish('won'); return; }
    this._refreshPlay();
  }

  doHint() {
    if (!this.model) return;
    if (this.rec.done) { this.openResult(); return; }   // finished: no hints (2026-12-12)
    const best = this._bestRank();
    const taken = this._takenRanks();
    const hr = hintRank(best, taken);
    if (hr == null) { this._msg = t('msg_hint_none'); this._refreshPlay(); return; }
    const w = this.model.wordAt(this.secret, hr);
    this._log('hint', w, hr);
    this.rec.guesses.push({ w, hint: true });
    this._lastGuess = w;
    this._msg = '';
    this._persist();
    this._refreshPlay();
  }

  _finish(kind) {
    if (this.rec.done) return;   // a finished puzzle's result never changes (2026-12-12)
    const id = this._log(kind === 'won' ? 'win' : 'giveup');
    this.rec.done = kind === 'won' ? 'won' : 'gave';
    this.rec.doneAt = Date.now();
    // The SERVER's live time at the finish (null offline): decides the Daily board (`_recordFinished`).
    try { const lt = liveNow(); if (lt != null) this.rec.doneLive = lt; } catch { /* not daily */ }
    if (id) this.rec.doneId = id;   // this phone's own finishing entry (2026-10-29, `_recordFinished`)
    this._persist();
    this._overlay = 'result';
    this.renderShell();
    this._recordFinished(this.rec, this.lang, this._k());
  }

  /** Record a finished puzzle ONCE, after checking the other phones (`_remote`): hints taken there
   *  count toward the medal, and a puzzle already solved or given up there is not counted again.
   *  `recorded` is set (and saved) in the same step as the recorder call, never before the check, so
   *  closing the app during the check leaves it to be recorded at the next open (`_enterPuzzle`). */
  async _recordFinished(rec, lang, k) {
    if (rec.recorded || this._recording) return;
    this._recording = true;
    try {
      // Ordered by the SERVER's time, this phone's own finishing entry left out (2026-10-29); a puzzle
      // finished before that id was kept falls back to the phone-time cut-off.
      const r = await this._remote(k, rec.doneId ? { exclude: rec.doneId } : { before: rec.doneAt || Date.now() });
      if (rec.recorded) return;
      const guesses = rec.guesses.filter((g) => !g.hint).length;
      const hints = Math.max(rec.guesses.filter((g) => g.hint).length, rec.rh | 0, (r && r.hints) | 0);
      if (r && rec.done === 'won' && (r.won || r.gave)) {
        rec.recorded = true; rec.elsewhere = true; this._persist();   // already counted, or given up, elsewhere
        return;
      }
      rec.recorded = true;
      this._persist();
      // `k` names the puzzle for the server's check; `unchecked`: no other phone could be read (offline),
      // so the server judges it when the log arrives (an alert, js/integrity.js checkContextoWin).
      // Daily = finished on the puzzle's own day by the server's live clock; offline or a phone clock
      // never makes a play daily (it still counts on the All board).
      const daily = Number.isFinite(rec.doneLive) && Number(rec.n) > 0 && puzzleNumber(new Date(rec.doneLive)) === Number(rec.n);
      try { withMode(() => ({ lang, daily: daily ? 1 : 0 }), lang, () => recordContexto(lang, rec.done === 'won', { guesses, hints, k, ...(daily ? { daily: true } : {}), ...(r ? {} : { unchecked: true }) }), { detail: { guesses, hints },
        log: () => ({ k, lang, daily: daily ? 1 : 0, done: rec.done, guesses, hints, rh: rec.rh | 0, elsewhere: r ? { hints: r.hints | 0, won: !!r.won, gave: !!r.gave } : null,
          all: rec.guesses.slice(0, 400).map((g) => [g.w, g.hint ? 1 : 0]), sess: this._sess && this._sess.k === k ? this._sess : null }) }); }
      catch (err) { console.error('[contexto] recordContexto', err); }
    } finally { this._recording = false; }
  }

  _playAnother() {
    const n = nextUnplayedEarlier(this.model, this.lang, this.save, this.n);
    if (n == null) return;
    this._enterPuzzle(n);
  }

  // --- render: shell dispatch --------------------------------------------------------------------

  renderShell() {
    if (this.screen === 'loading') return this.renderLoading();
    if (this.screen === 'error') return this.renderErrorScreen();
    return this.renderPlay();
  }

  renderLoading() {
    this.container.innerHTML = `
      <div class="ct-root ct-center">
        <div class="ct-spinner" aria-hidden="true"></div>
        <p>${esc(t('loading'))}</p>
      </div>`;
    this.root = this.container.querySelector('.ct-root');
    this._positionRoot();
  }

  renderErrorScreen() {
    this.container.innerHTML = `
      <div class="ct-root ct-center">
        <p>${esc(t('load_error'))}</p>
        <button type="button" class="gh-btn gh-btn--primary" data-action="retry">${esc(t('try_again'))}</button>
      </div>`;
    this.root = this.container.querySelector('.ct-root');
    this._positionRoot();
    this.root.querySelector('[data-action="retry"]').addEventListener('click', () => this._loadModel());
  }

  // --- render: the one game screen ----------------------------------------------------------------

  renderPlay() {
    const rec = this.rec;
    const guessCount = rec.guesses.filter((g) => !g.hint).length;
    const hintCount = rec.guesses.filter((g) => g.hint).length;
    const ranked = this._rankedGuesses();
    const sorted = ranked.slice().sort((a, b) => (a.rank == null ? Infinity : a.rank) - (b.rank == null ? Infinity : b.rank));
    this._sortedGuesses = sorted;
    const latest = this._lastGuess ? ranked.find((g) => g.w === this._lastGuess) : null;

    this.container.innerHTML = `
      <div class="ct-root">
        <div class="ct-info">
          <span class="ct-pnum">${esc(t('puzzle_label', { n: this.n }))}</span>
          <span class="ct-stat" data-role="guesses">${esc(countText('guesses_short', guessCount))}</span>
          <span class="ct-stat" data-role="hints">${esc(countText('hints_short', hintCount))}</span>
          <button type="button" class="ct-langchip" data-action="lang"
            aria-label="${esc(t('lang_chip_aria', { lang: this.lang.toUpperCase() }))}">${esc(this.lang.toUpperCase())}</button>
          <button type="button" class="ct-iconbtn" data-action="howto" aria-label="${esc(t('howto_aria'))}">${ICON_HELP}</button>
        </div>

        <form class="ct-inputrow" data-role="form">
          <input type="text" class="ct-input" data-role="input" autocapitalize="off" autocomplete="off"
            autocorrect="off" spellcheck="false" enterkeyhint="go" inputmode="text"
            placeholder="${esc(t('input_placeholder'))}" aria-label="${esc(t('input_aria'))}">
          <button type="submit" class="gh-btn gh-btn--primary" data-role="go">${esc(t('go'))}</button>
        </form>
        <p class="ct-msg" data-role="msg">${esc(this._msg || '')}</p>

        <div class="ct-latest" data-role="latest" ${latest ? '' : 'hidden'}>
          ${latest ? this._rowHTML(latest, true) : ''}
        </div>

        <div class="ct-listwrap" data-role="listwrap">
          <div class="ct-list" data-role="list">
            ${sorted.map((g) => this._rowHTML(g, false)).join('')}
          </div>
          <button type="button" class="ct-more" data-role="more" data-action="all" hidden></button>
        </div>

        <div class="ct-actions">
          <button type="button" class="gh-btn ct-actbtn" data-action="hint">${ICON_HINT}<span>${esc(t('action_hint'))}</span></button>
          <button type="button" class="gh-btn ct-actbtn" data-action="giveup">${esc(t('action_giveup'))}</button>
          <button type="button" class="gh-btn ct-actbtn" data-action="previous">${ICON_BOOK}<span>${esc(t('action_previous'))}</span></button>
        </div>
      </div>`;

    this.root = this.container.querySelector('.ct-root');
    this._positionRoot();
    this.el = {
      form: this.root.querySelector('[data-role="form"]'),
      input: this.root.querySelector('[data-role="input"]'),
      listwrap: this.root.querySelector('[data-role="listwrap"]'),
      list: this.root.querySelector('[data-role="list"]'),
      more: this.root.querySelector('[data-role="more"]'),
    };
    this.el.form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const v = this.el.input.value;
      this.el.input.value = '';
      this.submitGuess(v);
    });
    // Matt, 2026-09-28: "When I guess a word, the keyboard minimizes." Pressing Go would move
    // focus from the input to the button, and a phone closes its keyboard when the text field
    // loses focus. Cancelling pointerdown keeps focus in the field; the click still submits.
    this.root.querySelector('[data-role="go"]').addEventListener('pointerdown', (ev) => ev.preventDefault());
    this.root.querySelector('[data-action="lang"]').addEventListener('click', () => this._switchLang());
    this.root.querySelector('[data-action="howto"]').addEventListener('click', () => this.openHowTo());
    this.root.querySelector('[data-action="hint"]').addEventListener('click', () => this.doHint());
    this.root.querySelector('[data-action="giveup"]').addEventListener('click', () => this.openGiveUp());
    this.root.querySelector('[data-action="previous"]').addEventListener('click', () => this.openPrevious());
    this.el.more.addEventListener('click', () => this.openAll());

    requestAnimationFrame(() => this._rebuildList());

    if (this._overlay === 'result') this.openResult();
    else if (this._overlay === 'howto') this.openHowTo();
    else if (this._overlay === 'previous') this.openPrevious();
    else if (this._overlay === 'all') this.openAll();
    else if (this._overlay === 'giveup') this.openGiveUp();
  }

  /** After a guess or a hint: update the numbers, the message, the latest row and the list IN
   *  PLACE. renderPlay() rebuilds the whole screen, which destroys the text field and so closes
   *  the phone's keyboard after every guess; this keeps the same field, focused, so the next word
   *  can be typed straight away. Falls back to a full render if the screen is not up. */
  _refreshPlay() {
    if (this._dead || !this.root || !this.root.isConnected || !this.el || !this.el.input) { this.renderPlay(); return; }
    const rec = this.rec;
    const ranked = this._rankedGuesses();
    this._sortedGuesses = ranked.slice().sort((a, b) => (a.rank == null ? Infinity : a.rank) - (b.rank == null ? Infinity : b.rank));
    const latest = this._lastGuess ? ranked.find((g) => g.w === this._lastGuess) : null;
    this.root.querySelector('[data-role="guesses"]').textContent = countText('guesses_short', rec.guesses.filter((g) => !g.hint).length);
    this.root.querySelector('[data-role="hints"]').textContent = countText('hints_short', rec.guesses.filter((g) => g.hint).length);
    this.root.querySelector('[data-role="msg"]').textContent = this._msg || '';
    const latestEl = this.root.querySelector('[data-role="latest"]');
    latestEl.hidden = !latest;
    latestEl.innerHTML = latest ? this._rowHTML(latest, true) : '';
    this._rebuildList();
  }

  _rowHTML(g, isLatest) {
    const size = this.model.size;
    const b = g.rank != null ? band(g.rank) : 'far';
    const pct = g.rank != null ? barPct(g.rank, size) : 4;
    return `
      <div class="ct-row${isLatest ? ' ct-row--latest' : ''}" role="listitem"
        aria-label="${esc(g.w)}, ${g.rank != null ? esc(t('rank_aria', { rank: g.rank })) : ''}">
        <div class="ct-bar ct-bar--${b}" style="width:${pct}%;"></div>
        ${bandShapeSVG(b)}
        <span class="ct-word">${esc(g.w)}</span>
        ${g.hint ? `<span class="ct-hintmark" aria-label="${esc(t('hint_icon_aria'))}">${ICON_HINT}</span>` : ''}
        <span class="ct-rank">${g.rank != null ? g.rank : '?'}</span>
      </div>`;
  }

  /** Measure-then-trim, per docs/BUILDING-A-GAME.md Part 3: rebuild the FULL sorted list, then
   *  remove rows from the bottom until it fits the box it was actually given, showing "+N more"
   *  for what was trimmed. Never lets the list scroll (root CLAUDE.md's no-scroll rule).
   *  Rebuilds from `this._sortedGuesses` rather than trimming in place, so a later call (e.g. the
   *  viewport growing on rotation) can bring previously-trimmed rows back instead of the list only
   *  ever shrinking. */
  _rebuildList() {
    if (this._dead || !this.el || !this.el.list || !this.el.listwrap || !this._sortedGuesses) return;
    this.el.list.innerHTML = this._sortedGuesses.map((g) => this._rowHTML(g, false)).join('');
    this._layoutList();
  }

  _layoutList() {
    if (this._dead || !this.el || !this.el.list || !this.el.listwrap) return;
    const wrap = this.el.listwrap, list = this.el.list, more = this.el.more;
    if (!list.children.length) return;
    more.hidden = true;
    let removed = 0;
    const avail = () => wrap.clientHeight - (removed > 0 ? LIST_MORE_H : 0);
    while (list.children.length > 1 && list.scrollHeight > avail()) {
      list.removeChild(list.lastElementChild);
      removed++;
    }
    if (removed > 0) { more.hidden = false; more.textContent = t('list_more', { n: removed }); }
  }

  // --- overlays: how to play, previous games, give-up confirm, result -------------------------

  _openOverlay(html, onMount) {
    this.closeOverlay();
    const wrap = document.createElement('div');
    wrap.className = 'gh-overlay ct-overlay';
    wrap.dataset.role = 'overlay';
    wrap.innerHTML = html;
    this.root.appendChild(wrap);
    this._overlayEl = wrap;
    wrap.addEventListener('click', (ev) => { if (ev.target === wrap) this.closeOverlay(); });
    wrap.querySelectorAll('[data-action="close-overlay"]').forEach((el) => el.addEventListener('click', () => this.closeOverlay()));
    if (onMount) onMount(wrap);
  }

  closeOverlay() {
    if (this._overlayEl) { this._overlayEl.remove(); this._overlayEl = null; }
    this._overlay = null;
  }

  openHowTo() {
    this._overlay = 'howto';
    this._openOverlay(`
      <div class="gh-modal ct-howto" role="dialog" aria-modal="true">
        <button type="button" class="gh-modal__close" data-action="close-overlay" aria-label="${esc(t('close_aria'))}">&times;</button>
        <p class="ct-howto-goal"><b>${esc(t('howto_goal'))}</b></p>
        <div class="ct-howto-diagram">${this._howToDiagramSVG()}</div>
        <p class="ct-howto-caption">${esc(t('howto_caption'))}</p>
        <p class="ct-howto-example">${esc(t('howto_example'))}</p>
        <p class="ct-howto-edge">${esc(t('howto_edge_new'))}</p>
        <p class="ct-howto-edge">${esc(t('howto_edge_plural'))}</p>
        <p class="ct-howto-edge">${esc(t('howto_edge_medals'))}</p>
        <button type="button" class="gh-btn gh-btn--primary gh-btn--block" data-action="close-overlay">${esc(t('howto_close'))}</button>
      </div>`);
  }

  _howToDiagramSVG() {
    // Real rank numbers, not arbitrary example words - a lower number sitting on a fuller bar is
    // exactly the "closer meaning = lower rank" rule the caption states, with no dependency on
    // any specific secret (that concrete example is the separate "Secret cat: dog = rank 3" line).
    const rows = [
      { b: 'close', pct: 88, label: '3' },
      { b: 'near', pct: 46, label: '40' },
      { b: 'far', pct: 10, label: '900' },
    ];
    const rowH = 22, gap = 6, shapeSize = 15;
    const body = rows.map((r, i) => {
      const y = i * (rowH + gap);
      return `<rect x="0" y="${y}" width="200" height="${rowH}" rx="6" style="fill:var(--ct-surface-2)"/>
        <rect x="0" y="${y}" width="${r.pct * 2}" height="${rowH}" rx="6" style="fill:var(--ct-${r.b}-bar)"/>
        <g transform="translate(8, ${y + (rowH - shapeSize) / 2})">${bandShapeSVG(r.b, '', shapeSize)}</g>
        <text x="30" y="${y + rowH / 2 + 4}" font-size="12" font-weight="700" style="fill:var(--ct-ink)">${r.label}</text>`;
    }).join('');
    const h = rows.length * (rowH + gap) - gap;
    return `<svg viewBox="0 0 200 ${h}" role="img" aria-label="${esc(t('howto_diagram_aria'))}">${body}</svg>`;
  }

  openGiveUp() {
    if (this.rec && this.rec.done) { this.openResult(); return; }   // finished: nothing to give up (2026-12-12)
    this._overlay = 'giveup';
    this._openOverlay(`
      <div class="gh-modal" role="dialog" aria-modal="true">
        <button type="button" class="gh-modal__close" data-action="close-overlay" aria-label="${esc(t('close_aria'))}">&times;</button>
        <h2 class="gh-modal__title">${esc(t('giveup_confirm_title'))}</h2>
        <p>${esc(t('giveup_confirm_body'))}</p>
        <div class="gh-modal__actions">
          <button type="button" class="gh-btn" data-action="close-overlay">${esc(t('cancel'))}</button>
          <button type="button" class="gh-btn gh-btn--danger" data-action="confirm-giveup">${esc(t('confirm_giveup'))}</button>
        </div>
      </div>`, (wrap) => {
      wrap.querySelector('[data-action="confirm-giveup"]').addEventListener('click', () => {
        this.closeOverlay();
        this._finish('gave');
      });
    });
  }

  openResult() {
    this._overlay = 'result';
    this._resultPage = 0;
    this._openOverlay('', () => {});
    this._renderResult();
  }

  _renderResult() {
    const rec = this.rec;
    const guesses = rec.guesses.filter((g) => !g.hint).length;
    const hints = rec.guesses.filter((g) => g.hint).length;
    const name = this.profile && this.profile.name;
    const titleKey = rec.done === 'won' ? 'win_title' : 'gave_title';
    const detail = name
      ? t('result_detail_named', { name, n: this.n, guesses, hints })
      : t('result_detail', { n: this.n, guesses, hints });
    const from = this._resultPage * CLOSEST_PER_PAGE + 1;
    const to = Math.min(from + CLOSEST_PER_PAGE - 1, CLOSEST_MAX_RANK);
    const rows = [];
    for (let r = from; r <= to; r++) rows.push(`<div class="ct-crow"><span class="ct-crank">${r}</span><span class="ct-cword">${esc(this.model.wordAt(this.secret, r))}</span></div>`);
    const canPrev = from > 1, canNext = to < CLOSEST_MAX_RANK;
    const another = nextUnplayedEarlier(this.model, this.lang, this.save, this.n);

    this._overlayEl.innerHTML = `
      <div class="gh-modal ct-result" role="dialog" aria-modal="true">
        <button type="button" class="gh-modal__close" data-action="close-overlay" aria-label="${esc(t('close_aria'))}">&times;</button>
        <h2 class="gh-modal__title">${esc(t(titleKey))}</h2>
        ${rec.done === 'won' ? `<p class="ct-result-medal">${esc(t('medal_' + (contextoMedal(hints) || 'none')))}</p>` : ''}
        <p class="ct-result-word">${esc(t('result_word', { word: this.word }))}</p>
        <p class="ct-result-detail">${esc(detail)}</p>
        <p class="ct-closest-title">${esc(t('closest_words'))}</p>
        <div class="ct-closest-grid">${rows.join('')}</div>
        <div class="ct-pager">
          <button type="button" class="gh-btn--icon gh-btn" data-action="page-prev" aria-label="${esc(t('page_prev_aria'))}" ${canPrev ? '' : 'disabled'}>&larr;</button>
          <span class="ct-page-label">${esc(t('page_label', { from, to }))}</span>
          <button type="button" class="gh-btn--icon gh-btn" data-action="page-next" aria-label="${esc(t('page_next_aria'))}" ${canNext ? '' : 'disabled'}>&rarr;</button>
        </div>
        ${another != null ? `<button type="button" class="gh-btn gh-btn--primary gh-btn--block" data-action="play-another">${esc(t('play_another'))}</button>` : `<p class="ct-nomore">${esc(t('no_more_puzzles'))}</p>`}
      </div>`;
    this._overlayEl.querySelector('[data-action="close-overlay"]').addEventListener('click', () => this.closeOverlay());
    const prevBtn = this._overlayEl.querySelector('[data-action="page-prev"]');
    const nextBtn = this._overlayEl.querySelector('[data-action="page-next"]');
    if (prevBtn) prevBtn.addEventListener('click', () => { if (this._resultPage > 0) { this._resultPage--; this._renderResult(); } });
    if (nextBtn) nextBtn.addEventListener('click', () => { if (to < CLOSEST_MAX_RANK) { this._resultPage++; this._renderResult(); } });
    const againBtn = this._overlayEl.querySelector('[data-action="play-another"]');
    if (againBtn) againBtn.addEventListener('click', () => { this.closeOverlay(); this._playAnother(); });
  }

  /** Every guess, best first, ten to a page (Matt, 2026-09-29: "I should always be able to see
   *  all my guesses if I want to"). The main list only shows what fits on one screen; its "+N
   *  more" button opens this. Paged, never scrolled (the repo's no-scroll rule). */
  openAll() {
    this._overlay = 'all';
    this._allPage = 0;
    this._openOverlay('', () => {});
    this._renderAll();
  }

  _renderAll() {
    const sorted = this._sortedGuesses || [];
    const pages = Math.max(1, Math.ceil(sorted.length / ALL_PER_PAGE));
    this._allPage = Math.min(Math.max(0, this._allPage | 0), pages - 1);
    const from = this._allPage * ALL_PER_PAGE;
    const rows = sorted.slice(from, from + ALL_PER_PAGE).map((g) => this._rowHTML(g, false)).join('');
    const to = Math.min(from + ALL_PER_PAGE, sorted.length);
    this._overlayEl.innerHTML = `
      <div class="gh-modal ct-all" role="dialog" aria-modal="true">
        <button type="button" class="gh-modal__close" data-action="close-overlay" aria-label="${esc(t('close_aria'))}">&times;</button>
        <h2 class="gh-modal__title">${esc(t('all_title', { n: sorted.length }))}</h2>
        <div class="ct-all-list" role="list">${rows}</div>
        ${pages > 1 ? `<div class="ct-pager">
          <button type="button" class="gh-btn--icon gh-btn" data-action="all-prev" aria-label="${esc(t('all_prev_aria'))}" ${this._allPage > 0 ? '' : 'disabled'}>&larr;</button>
          <span class="ct-page-label">${esc(t('all_page', { from: from + 1, to, total: sorted.length }))}</span>
          <button type="button" class="gh-btn--icon gh-btn" data-action="all-next" aria-label="${esc(t('all_next_aria'))}" ${this._allPage < pages - 1 ? '' : 'disabled'}>&rarr;</button>
        </div>` : ''}
      </div>`;
    this._overlayEl.querySelector('[data-action="close-overlay"]').addEventListener('click', () => this.closeOverlay());
    const prev = this._overlayEl.querySelector('[data-action="all-prev"]');
    const next = this._overlayEl.querySelector('[data-action="all-next"]');
    if (prev) prev.addEventListener('click', () => { this._allPage--; this._renderAll(); });
    if (next) next.addEventListener('click', () => { this._allPage++; this._renderAll(); });
  }

  openPrevious() {
    this._overlay = 'previous';
    this._prevViewedN = this.n;
    this._openOverlay('', () => {});
    this._renderPrevious();
  }

  _renderPrevious() {
    const todayN = puzzleNumber(new Date());
    const n = Math.min(Math.max(1, this._prevViewedN), todayN);
    this._prevViewedN = n;
    const st = puzzleStatus(this.model, this.lang, this.save, n);
    const statusText = st.status === 'new' ? t('status_new')
      : st.status === 'progress' ? t('status_progress', { n: st.guesses })
      : st.status === 'solved' ? t('status_solved', { n: st.guesses })
      : t('status_gave');
    this._overlayEl.innerHTML = `
      <div class="gh-modal ct-previous" role="dialog" aria-modal="true">
        <button type="button" class="gh-modal__close" data-action="close-overlay" aria-label="${esc(t('close_aria'))}">&times;</button>
        <h2 class="gh-modal__title">${esc(t('previous_games_title'))}</h2>
        <div class="ct-stepper">
          <button type="button" class="gh-btn--icon gh-btn" data-action="step-prev" aria-label="${esc(t('stepper_prev_aria'))}" ${n <= 1 ? 'disabled' : ''}>&larr;</button>
          <span class="ct-stepper-n">${esc(t('puzzle_label', { n }))}</span>
          <button type="button" class="gh-btn--icon gh-btn" data-action="step-next" aria-label="${esc(t('stepper_next_aria'))}" ${n >= todayN ? 'disabled' : ''}>&rarr;</button>
        </div>
        <p class="ct-prev-status">${esc(statusText)}</p>
        <div class="gh-modal__actions">
          <button type="button" class="gh-btn" data-action="random">${esc(t('random_btn'))}</button>
          <button type="button" class="gh-btn gh-btn--primary" data-action="play">${esc(t('play_btn'))}</button>
        </div>
      </div>`;
    this._overlayEl.querySelector('[data-action="close-overlay"]').addEventListener('click', () => this.closeOverlay());
    const prevBtn = this._overlayEl.querySelector('[data-action="step-prev"]');
    const nextBtn = this._overlayEl.querySelector('[data-action="step-next"]');
    if (prevBtn) prevBtn.addEventListener('click', () => { if (n > 1) { this._prevViewedN = n - 1; this._renderPrevious(); } });
    if (nextBtn) nextBtn.addEventListener('click', () => { if (n < todayN) { this._prevViewedN = n + 1; this._renderPrevious(); } });
    this._overlayEl.querySelector('[data-action="random"]').addEventListener('click', () => {
      const r = randomUnfinished(this.model, this.lang, this.save, todayN);
      if (r != null) { this._prevViewedN = r; this._renderPrevious(); }
    });
    this._overlayEl.querySelector('[data-action="play"]').addEventListener('click', () => {
      this.closeOverlay();
      this._enterPuzzle(n);
    });
  }

  // --- layout: one screen, no scrolling ---------------------------------------------------------

  /** Same technique as sudoku/js/ui.js `_positionRoot()`: pins `.ct-root` to the REAL on-screen
   *  box of `this.container` (`#contexto` standalone, `.hub-game` mounted) by measurement, since
   *  a CSS-only `inset: 0` has no defined box to fill inside the hub's mount point. */
  _positionRoot() {
    if (!this.root || !this.container) return;
    const r = this.container.getBoundingClientRect();
    // window.innerHeight, NOT visualViewport.height (2026-09-29). On an iPhone the keyboard shrinks
    // only the VISUAL viewport, and js/viewport.js fires on window size changes, so a render done
    // while the keyboard was up (e.g. the win panel) sized the game to the half screen above it and
    // nothing ever grew it back when the keyboard closed: Matt's screenshot showed one guess and
    // "+2 more" on a half-empty screen. The layout viewport does not change with the keyboard, so
    // sizing to it is right in both states; the input sits at the top, so it is never covered.
    const vh = window.innerHeight || 0;
    if (!vh) return;
    this.root.style.left = Math.round(r.left) + 'px';
    this.root.style.width = Math.round(r.width || window.innerWidth || 0) + 'px';
    this.root.style.top = Math.round(r.top) + 'px';
    this.root.style.height = Math.max(200, Math.round(vh - r.top)) + 'px';
  }

  destroy() {
    this._dead = true;
    window.removeEventListener('online', this._onOnline);
    if (this._onVis) { document.removeEventListener('visibilitychange', this._onVis); this._onVis = null; }
    if (this._offViewport) { this._offViewport(); this._offViewport = null; }
    if (this._offLang) { this._offLang(); this._offLang = null; }
    this.container.innerHTML = '';
  }

  /** Autosave/resume built in (root CLAUDE.md's second isInProgress() meaning): the save is
   *  written after every guess and every hint, so leaving mid-puzzle is lossless. */
  isInProgress() { return false; }
}

// --- the module contract ---------------------------------------------------------------------

let instance = null;

function ensureStylesheet() {
  if (!document.querySelector('link[data-gh-ui-css="1"]')) {
    const ui = document.createElement('link');
    ui.rel = 'stylesheet';
    ui.href = new URL('../../css/ui.css', import.meta.url).href;
    ui.setAttribute('data-gh-ui-css', '1');
    document.head.appendChild(ui);
  }
  if (document.querySelector('link[data-contexto-css]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('../css/contexto.css', import.meta.url).href;
  link.setAttribute('data-contexto-css', '1');
  document.head.appendChild(link);
}

export function init(container) {
  ensureStylesheet();
  if (instance) instance.destroy();
  instance = new ContextoUI(container);
  instance._offViewport = onViewportResize(() => {
    instance._positionRoot();
    if (instance.screen === 'play') instance._rebuildList();
  });
  instance._offLang = onLangChange(() => {
    if (instance.screen === 'play') instance.renderPlay();
  });
  return instance;
}

export function destroy() {
  if (instance) { instance.destroy(); instance = null; }
}

export function isInProgress() { return instance ? instance.isInProgress() : false; }

export default { init, destroy, isInProgress };

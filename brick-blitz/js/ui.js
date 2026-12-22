// brick-blitz/js/ui.js — Brick Breaker's DOM shell: setup screen (over a live attract-mode demo),
// HUD, pause / game-over / how-to-play overlays, input, the clock, and stats. The engine
// (game.js) owns every rule and every pixel on the canvas.
//
// isInProgress(): the LITERAL meaning (no mid-run resume, same class as Snake): true while
// a run is live, so the hub confirms before navigating away. A run that is left with points on the
// board is still RECORDED (destroy() finishes it), so a hub back-tap never loses a score; one cut off by the app
// closing is kept as it goes and recorded at the next start (run-save.js).

import { createGame, DIFFS, POWER_COLORS } from './game.js';
import { STRINGS } from './strings.js';
import { makeT, onLangChange } from '../../js/i18n.js';
import { onViewportResize } from '../../js/viewport.js';
import { loadStats } from '../../js/game-stats.js';
import { openRun, recordRun, recoverRuns } from './run-save.js';
import { loadProfile } from '../../js/profile-store.js';
import { diffShapeSVG, tierOf } from '../../js/difficulty-tiers.js';

const t = makeT(STRINGS);
const SETTINGS_KEY = 'gamehub.brickblitz.v1';
const MODES = ['arcade', 'endless'];

function readJSON(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } }
function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); }
  catch (err) { console.error('[brickblitz] settings save failed', err); }
}
/** Last-used settings beat the profile's first opponent skill (1/2/3 -> easy/medium/hard) beat Medium. */
function loadSettings() {
  const saved = readJSON(SETTINGS_KEY) || {};
  const mode = MODES.includes(saved.mode) ? saved.mode : 'arcade';
  if (DIFFS.includes(saved.difficulty)) return { difficulty: saved.difficulty, mode };
  let skillDiff = null;
  try {
    const p = loadProfile();
    const skill = p && p.opponents && p.opponents[0] ? p.opponents[0].skill : null;
    skillDiff = skill === 1 ? 'easy' : skill === 3 ? 'hard' : skill === 2 ? 'medium' : null;
  } catch { /* no profile is fine */ }
  return { difficulty: skillDiff || 'medium', mode };
}
/** The best score is read from the shared stats store, never a local high-score table: one home
 *  for a score, so it cannot disagree with My Stats or the leaderboard. */
function bestFor(diff) {
  try {
    const bz = (loadStats().games.brickblitz || {}).bz || {};
    return (bz.bestScoreByDiff || {})[diff] | 0;
  } catch { return 0; }
}
const fmt = (n) => (Math.max(0, Math.floor(n)) | 0).toLocaleString();
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const X_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" fill="none"/></svg>';
const PAUSE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor"/></svg>';

/** How-to-play: the picture IS the explanation (Matt, 2026-09-23: "way too many words"). Two rows,
 *  each icon with a one- or two-word label under it: brick kinds (a two-hit brick is told apart by
 *  its inner outline and rivets, never colour), the alien with its bomb, the saucer; then the four
 *  capsules by LETTER. Built at render time so the labels follow the language. */
const HELP_ALIEN = ['..X.....X..', '...X...X...', '..XXXXXXX..', '.XX.XXX.XX.', 'XXXXXXXXXXX', 'X.XXXXXXX.X', 'X.X.....X.X', '...XX.XX...'];
function helpDiagramSVG() {
  const COLS = [32.5, 97.5, 162.5, 227.5];
  const label = (i, y, key) => `<text x="${COLS[i]}" y="${y}" text-anchor="middle" font-size="11" font-weight="700" fill="#e7d7ff">${esc(t(key))}</text>`;
  const cap = (i, k) => `<g transform="translate(${COLS[i]} 76)"><rect x="-22" y="-10" width="44" height="20" rx="10" fill="${POWER_COLORS[k]}"/>
    <text x="0" y="5" text-anchor="middle" font-size="14" font-weight="900" font-style="italic" fill="#12002b">${k}</text></g>`;
  let alien = '';
  HELP_ALIEN.forEach((row, r) => [...row].forEach((ch, c) => { if (ch === 'X') alien += `<rect x="${144 + c * 2.6}" y="${10 + r * 2.6}" width="2.7" height="2.7"/>`; }));
  return `<svg class="bx-help-svg" viewBox="0 0 260 108" role="img" aria-hidden="true">
    <rect x="7.5" y="10" width="50" height="22" rx="5" fill="rgba(255,46,151,.35)" stroke="#ff2e97" stroke-width="2"/>
    <rect x="72.5" y="10" width="50" height="22" rx="5" fill="rgba(0,245,212,.6)" stroke="#00f5d4" stroke-width="2"/>
    <rect x="76.5" y="14" width="42" height="14" rx="3" fill="none" stroke="#fff" stroke-width="1.4"/>
    <circle cx="80.5" cy="21" r="2" fill="#fff"/><circle cx="114.5" cy="21" r="2" fill="#fff"/>
    <g fill="#00bbf9">${alien}</g>
    <path d="M178 14 l3 4 l-3 4 l3 4" fill="none" stroke="#ffd1ea" stroke-width="2" stroke-linecap="round"/>
    <ellipse cx="227.5" cy="23" rx="23" ry="6" fill="#ff2e97"/><path d="M217.5 21 a10 7 0 0 1 20 0 z" fill="#c9fff6"/>
    <circle cx="215.5" cy="24" r="2" fill="#fff200"/><circle cx="227.5" cy="24" r="2" fill="#6b0f45"/><circle cx="239.5" cy="24" r="2" fill="#fff200"/>
    ${label(0, 48, 'hl_brick1')}${label(1, 48, 'hl_brick2')}${label(2, 48, 'hl_alien')}${label(3, 48, 'hl_ufo')}
    ${cap(0, 'M')}${cap(1, 'W')}${cap(2, 'L')}${cap(3, 'S')}
    ${label(0, 102, 'hl_M')}${label(1, 102, 'hl_W')}${label(2, 102, 'hl_L')}${label(3, 102, 'hl_S')}
  </svg>`;
}

let instance = null;

class BrickBlitzUI {
  constructor(container) {
    this.host = container;
    this.settings = loadSettings();
    this.screen = 'setup';       // setup | game | paused | over | victory | help
    this.runActive = false;
    this.raf = 0;
    this.last = 0;
    this.touch = matchMedia('(hover: none)').matches;
    this.reduceMQ = matchMedia('(prefers-reduced-motion: reduce)');
    this.reduce = this.reduceMQ.matches;
    this._onReduce = (e) => { this.reduce = e.matches; };
    if (this.reduceMQ.addEventListener) this.reduceMQ.addEventListener('change', this._onReduce);
    this.pointer = { active: false, id: null, sx: 0, spx: 0, moved: 0, t: 0 };
    this._hud = {};
    this._ensureCss();
    this._build();

    this.game = createGame(this.canvas, {
      t, reduce: () => this.reduce,
      onHud: () => this._syncHud(),
      onCombo: (c, bump) => this._combo(c, bump),
      onStage: (n, key, endless) => this._stageStarted(n, key, endless),
      onStageClear: (bonus) => this._say(t('say_clear', { n: bonus })),
      onLifeLost: (n) => this._say(t('say_life', { n })),
      onGameOver: () => this._gameOver(),
      onVictory: () => this._victory(),
    });

    this._onKey = (e) => this._keyDown(e);
    this._onKeyUp = (e) => this._keyUp(e);
    this._onVis = () => { if (document.hidden) { this._keepRun(true); if (this.screen === 'game') this._pause(); this._stop(); } else this._start(); };
    document.addEventListener('keydown', this._onKey);
    document.addEventListener('keyup', this._onKeyUp);
    document.addEventListener('visibilitychange', this._onVis);
    this._onHide = () => this._keepRun(true);
    window.addEventListener('pagehide', this._onHide);
    this._offResize = onViewportResize(() => this._layout());
    // The stage's size also changes with no viewport event at all: the module stylesheet landing
    // after the first paint, a flex settle, the hub chrome collapsing. A ResizeObserver catches
    // those (docs/BUILDING-A-GAME.md, "The .hub-game height trap"); size-change-only, so cheap.
    this._stageSize = '';
    this._ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      const k = this.stage.clientWidth + 'x' + this.stage.clientHeight;
      if (k !== this._stageSize) this._layout();
    }) : null;
    if (this._ro) this._ro.observe(this.stage);
    this._offLang = onLangChange(() => this._relabel());

    this._layout();
    this.game.attract();
    this._showSetup();
    this._start();
    recoverRuns().then((n) => { if (n && instance === this) this._syncSetupBest(); });
  }

  _ensureCss() {
    const href = new URL('../css/brick-blitz.css', import.meta.url).href;
    if (![...document.styleSheets].some((s) => s.href === href) && !document.querySelector(`link[href="${href}"]`)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet'; link.href = href;
      document.head.appendChild(link);
    }
  }

  // --- DOM -------------------------------------------------------------------------------------
  _build() {
    this.host.innerHTML = `
      <div class="bx-root">
        <div class="bx-hud" data-role="hud">
          <span class="bx-h"><small data-l="hud_score"></small><strong data-hud="score">0</strong></span>
          <span class="bx-h bx-h-c"><small data-hud="stageLabel"></small><strong data-hud="stage">1</strong></span>
          <span class="bx-h"><small data-l="hud_lives"></small><span class="bx-lives" data-hud="lives"></span></span>
          <span class="bx-h bx-h-v"><small data-l="hud_best"></small><strong data-hud="best">0</strong></span>
        </div>
        <div class="bx-stage" data-role="stage">
          <div class="bx-screen" data-role="screen">
            <canvas class="bx-canvas" role="img"></canvas>
            <div class="bx-combo" data-role="combo" aria-hidden="true"><b data-role="comboNum">x2</b><span data-l="combo"></span></div>
            <div class="bx-banner" data-role="banner" aria-hidden="true"><span data-role="bannerTop"></span><b data-role="bannerMain"></b></div>
            <div class="bx-scan" aria-hidden="true"></div>
          </div>
        </div>
        <div class="bx-dock" data-role="dock">
          <button type="button" class="bx-ibtn" data-act="pause">${PAUSE_SVG}<span data-l="pause"></span></button>
        </div>

        <div class="bx-ov bx-ov-setup" data-ov="setup">
          <div class="bx-setup">
            <h2 class="bx-logo" data-l="title"></h2>
            <p class="bx-tag" data-l="tagline"></p>
            <div class="bx-field">
              <span class="bx-label" data-l="difficulty"></span>
              <div class="bx-segrow" role="group" data-role="diffs"></div>
            </div>
            <div class="bx-field">
              <span class="bx-label" data-l="mode"></span>
              <div class="bx-segrow" role="group" data-role="modes"></div>
            </div>
            <button type="button" class="bx-mbtn" data-act="play"><span data-l="play"></span></button>
            <button type="button" class="bx-mbtn bx-alt" data-act="howto"><span data-l="howto"></span></button>
            <p class="bx-best" data-role="setupBest"></p>
          </div>
        </div>

        <div class="bx-ov" data-ov="pause" hidden>
          <div class="bx-card">
            <h2 class="bx-h2" data-l="paused"></h2>
            <div class="bx-menu">
              <button type="button" class="bx-mbtn bx-alt" data-act="resume"><span data-l="resume"></span></button>
              <button type="button" class="bx-mbtn" data-act="quit"><span data-l="quit"></span></button>
            </div>
          </div>
        </div>

        <div class="bx-ov" data-ov="over" hidden>
          <div class="bx-card">
            <button type="button" class="bx-x" data-act="menu" data-la="aria_close">${X_SVG}</button>
            <p class="bx-kick" data-role="overKick"></p>
            <h2 class="bx-h2" data-role="overTitle"></h2>
            <p class="bx-scoreline" data-role="overScore"></p>
            <p class="bx-record" data-role="overRecord" hidden></p>
            <p class="bx-note" data-role="overNote"></p>
            <div class="bx-menu">
              <button type="button" class="bx-mbtn" data-act="again"><span data-role="againLabel"></span></button>
              <button type="button" class="bx-mbtn bx-alt" data-act="menu"><span data-l="menu"></span></button>
            </div>
          </div>
        </div>

        <div class="bx-ov" data-ov="help" hidden>
          <div class="bx-card bx-help" role="dialog" aria-modal="true">
            <button type="button" class="bx-x" data-act="helpClose" data-la="aria_close">${X_SVG}</button>
            <h2 class="bx-h2 bx-h2-sm" data-l="howto"></h2>
            <p class="bx-help-goal" data-l="help_goal"></p>
            <div data-role="helpSvg"></div>
            <p class="bx-help-line" data-l="help_controls"></p>
            <button type="button" class="bx-mbtn bx-alt" data-act="helpClose"><span data-l="help_close"></span></button>
          </div>
        </div>
        <p class="bx-sr" aria-live="polite" data-role="live"></p>
      </div>`;
    const q = (s) => this.host.querySelector(s);
    this.root = q('.bx-root');
    this.stage = q('[data-role="stage"]');
    this.screenEl = q('[data-role="screen"]');
    this.canvas = q('.bx-canvas');
    this.comboEl = q('[data-role="combo"]');
    this.comboNum = q('[data-role="comboNum"]');
    this.banner = q('[data-role="banner"]');
    this.liveEl = q('[data-role="live"]');
    this.ov = {};
    this.root.querySelectorAll('[data-ov]').forEach((el) => { this.ov[el.dataset.ov] = el; });
    this.hudEls = {};
    this.root.querySelectorAll('[data-hud]').forEach((el) => { this.hudEls[el.dataset.hud] = el; });

    this.root.addEventListener('click', (e) => this._click(e));
    // Pointer input lives on the stage (the canvas plus the dark margin around it), so a thumb
    // resting just below the field still steers. Pointer capture keeps a drag alive past its edge.
    this._onDown = (e) => this._pointerDown(e);
    this._onMove = (e) => this._pointerMove(e);
    this._onUp = (e) => this._pointerUp(e);
    this.stage.addEventListener('pointerdown', this._onDown);
    this.stage.addEventListener('pointermove', this._onMove);
    this.stage.addEventListener('pointerup', this._onUp);
    this.stage.addEventListener('pointercancel', this._onUp);
    // Scroll-leak guard, root-scoped (never document: root CLAUDE.md, "Scroll and touch rules").
    this._onTouchMove = (e) => { if (this.screen === 'game') e.preventDefault(); };
    this.root.addEventListener('touchmove', this._onTouchMove, { passive: false });
    this._relabel();
  }

  /** Every translated label, re-applied on a language switch. */
  _relabel() {
    this.root.querySelectorAll('[data-l]').forEach((el) => { el.textContent = t(el.dataset.l); });
    this.root.querySelectorAll('[data-la]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.la)); });
    this.canvas.setAttribute('aria-label', t('aria_canvas'));
    this.root.querySelector('[data-role="helpSvg"]').innerHTML = helpDiagramSVG();
    const d = this.settings.difficulty, m = this.settings.mode;
    this.root.querySelector('[data-role="diffs"]').setAttribute('aria-label', t('difficulty'));
    this.root.querySelector('[data-role="diffs"]').innerHTML = DIFFS.map((id) => `
      <button type="button" class="bx-seg${d === id ? ' is-on' : ''}" data-diff="${id}" aria-pressed="${d === id}">
        ${diffShapeSVG(tierOf(id))}<span>${esc(t('diff_' + id))}</span></button>`).join('');
    this.root.querySelector('[data-role="modes"]').setAttribute('aria-label', t('mode'));
    this.root.querySelector('[data-role="modes"]').innerHTML = MODES.map((id) => `
      <button type="button" class="bx-seg bx-seg-2${m === id ? ' is-on' : ''}" data-mode="${id}" aria-pressed="${m === id}">
        <span>${esc(t('mode_' + id))}</span><small>${esc(t('mode_' + id + '_sub'))}</small></button>`).join('');
    this._syncSetupBest();
    if (this.game) { this._hud = {}; this._syncHud(); }
    if (this.screen === 'over' || this.screen === 'victory') this._fillOver(this._lastOver);
  }
  _syncSetupBest() {
    const d = this.settings.difficulty;
    this.root.querySelector('[data-role="setupBest"]').textContent = t('best', { diff: t('diff_' + d), n: fmt(bestFor(d)) });
  }
  _setHud(k, v, html) {
    if (this._hud[k] === v) return;
    this._hud[k] = v;
    const el = this.hudEls[k]; if (!el) return;
    if (html) el.innerHTML = v; else el.textContent = v;
  }
  _syncHud() {
    const g = this.game;
    const live = !g.demo;
    this._setHud('score', fmt(live ? g.score : 0));
    this.root.classList.toggle('is-long', Math.max(this._runBest | 0, live ? g.score : 0) >= 1e5);
    this._setHud('stageLabel', t(g.endless ? 'hud_wave' : 'hud_stage'));
    this._setHud('stage', String(g.stageNum));
    this._setHud('lives', '<i></i>'.repeat(Math.max(0, Math.min(5, live ? g.lives : 0))), true);
    this._setHud('best', fmt(Math.max(this._runBest | 0, live ? g.score : 0)));
  }
  _combo(c, bump) {
    if (c >= 2) {
      this.comboNum.textContent = 'x' + c;
      this.comboEl.classList.add('is-on');
      if (bump && !this.reduce) { this.comboEl.classList.remove('is-pop'); void this.comboEl.offsetWidth; this.comboEl.classList.add('is-pop'); }
      this._comboT = 1.4;
    }
  }
  _stageStarted(n, key, endless) {
    this.root.querySelector('[data-role="bannerTop"]').textContent = t(endless ? 'banner_wave' : 'banner_stage', { n: String(n).padStart(2, '0') });
    this.root.querySelector('[data-role="bannerMain"]').textContent = key ? t(key) : t('mode_endless');
    this.banner.classList.remove('is-show'); void this.banner.offsetWidth; this.banner.classList.add('is-show');
    this._say(endless ? t('say_wave', { n }) : t('say_stage', { n, name: t(key) }));
  }
  _say(s) { this.liveEl.textContent = s; }

  _showOnly(name) {
    for (const k of Object.keys(this.ov)) this.ov[k].hidden = k !== name;
    this.root.classList.toggle('is-setup', name === 'setup' || (name === 'help' && !this.runActive));
  }
  _showSetup() {
    this.screen = 'setup';
    this._syncSetupBest();
    this._showOnly('setup');
  }

  // --- layout ----------------------------------------------------------------------------------
  _layout() {
    const w = this.stage.clientWidth, h = this.stage.clientHeight;
    if (!w || !h) { requestAnimationFrame(() => { if (instance === this) this._layout(); }); return; }
    this._stageSize = w + 'x' + h;
    const size = this.game.layout(w - 8, h - 8);
    this.screenEl.style.width = size.w + 'px';
    this.screenEl.style.height = size.h + 'px';
    this.game.render(this.touch);
  }

  // --- run lifecycle ---------------------------------------------------------------------------
  _play() {
    const d = this.settings.difficulty;
    this._runBest = bestFor(d);
    this.runActive = true;
    this.screen = 'game';
    this._showOnly(null);
    this._hud = {};
    this._base = null;
    this._openRun();
    this.game.startRun(this.settings.mode, d);
    this._start();
  }
  _pause() {
    if (this.screen !== 'game') return;
    this.screen = 'paused';
    this._askQuit(false);
    this._showOnly('pause');
    this.root.querySelector('[data-act="resume"]').focus({ preventScroll: true });
  }
  _resume() {
    if (this.screen !== 'paused') return;
    this.screen = 'game';
    this._showOnly(null);
    this.last = performance.now();
    this._start();
  }
  /** Quit asks twice: the button turns into the question. */
  _askQuit(on) {
    this._quitAsked = on;
    const l = this.root.querySelector('[data-act="quit"] span');
    l.dataset.l = on ? 'quit_sure' : 'quit';
    l.textContent = t(l.dataset.l);
  }
  _openRun() { this._run = openRun(); this._kept = { score: 0, at: 0 }; }
  /** The run as it stands, in the shape run-save.js records. After "Go endless" the score carries on, so only what was
   *  earned since the Arcade clear (`_base`, already recorded) is added to the lifetime totals. */
  _runData(end) {
    const s = this.game.summary, b = this._base || { score: 0, bricks: 0, stages: 0 };
    return { at: Date.now(), mode: s.endless ? 'endless' : 'arcade', diff: this.game.difficulty, score: s.score,
      extras: { bricks: s.bricks - b.bricks, stages: s.stages - b.stages, bestCombo: s.bestCombo, circuit: s.circuit && !this._base, endless: s.endless, ...(b.score ? { from: b.score } : {}) },
      log: { ...this.game.privateLog, end } };
  }
  /** Keep the live run on the phone: about once a second while it scores, at once when `now`. */
  _keepRun(now) {
    if (!this.runActive) return;
    const score = this.game.score, at = Date.now();
    if (score === this._kept.score || score <= (this._base ? this._base.score : 0) || (!now && at - this._kept.at < 1000)) return;
    if (this._run.keep(this._runData('live'))) this._kept = { score, at };
  }
  /** Record the run, once. Only a run that actually scored is worth a stats row when the player
   *  walks away mid-run (quit / hub back); a run that ENDED (game over, circuit cleared) always
   *  records, zero or not. Returns true when this beat the stored best for the difficulty. */
  _finishRun(ended) {
    if (!this.runActive) return false;
    this._keepRun(true);
    this.runActive = false;
    const s = this.game.summary;
    if (!ended && !(s.score > (this._base ? this._base.score : 0))) { this._run.done(); return false; }
    const before = bestFor(this.game.difficulty);
    // WHICH game (js/game-stats.js withMode, 2026-10-30): Arcade or Endless, with the run's score
    // kept as that mode's best (the recorder's own bests do not tell Endless apart).
    let st = null;
    try { st = recordRun(this._runData(ended ? (s.circuit && !this._base ? 'cleared' : 'over') : 'left')); }
    catch (err) { console.error('[brickblitz] recording the result failed', err); }
    if (st) this._run.done(); else this._run.leave();
    return s.score > before;
  }
  /** After an Arcade clear (already recorded): Endless is its own result, carrying the score and lives. */
  _goEndless() {
    const s = this.game.summary;
    this._base = { score: s.score, bricks: s.bricks, stages: s.stages };
    this._runBest = bestFor(this.game.difficulty);
    this.runActive = true;
    this._openRun();
    this.game.continueEndless();
  }
  _gameOver() {
    const rec = this._finishRun(true);
    const s = this.game.summary;
    this._lastOver = { kind: 'over', score: s.score, rec, bestCombo: s.bestCombo, bricks: s.bricks };
    this.screen = 'over';
    this._fillOver(this._lastOver);
    this._showOnly('over');
    this._say(t('say_over', { n: s.score }));
    this.root.querySelector('[data-act="again"]').focus({ preventScroll: true });
  }
  _victory() {
    // Counted the moment the circuit is cleared (2026-12-22): it waited for this screen to close, so closing the app
    // here lost it, and "Go endless" filed the Arcade clear under Endless only.
    const rec = this._finishRun(true);
    const s = this.game.summary;
    this._lastOver = { kind: 'victory', score: s.score, rec, bestCombo: s.bestCombo, bricks: s.bricks };
    this.screen = 'victory';
    this._fillOver(this._lastOver);
    this._showOnly('over');
    this.root.querySelector('[data-act="again"]').focus({ preventScroll: true });
  }
  _fillOver(o) {
    if (!o) return;
    const q = (r) => this.root.querySelector(`[data-role="${r}"]`);
    const v = o.kind === 'victory';
    q('overKick').textContent = t(v ? 'victory_kick' : 'over_kick');
    q('overTitle').textContent = t(v ? 'victory_title' : 'over_title');
    q('overScore').textContent = fmt(o.score);
    q('overRecord').hidden = !o.rec;
    q('overRecord').textContent = t('new_best');
    q('overNote').textContent = v ? t('victory_note') : t('over_note', { n: o.bestCombo, b: o.bricks });
    q('againLabel').textContent = t(v ? 'go_endless' : 'play_again');
  }
  _toMenu() {
    this._finishRun(false);
    this.game.attract();
    this._comboT = 0; this.comboEl.classList.remove('is-on');
    this._showSetup();
    this._start();
  }

  // --- input -----------------------------------------------------------------------------------
  _click(e) {
    const seg = e.target.closest('[data-diff], [data-mode]');
    if (seg) {
      if (seg.dataset.diff) this.settings.difficulty = seg.dataset.diff;
      else this.settings.mode = seg.dataset.mode;
      saveSettings(this.settings);
      const row = seg.parentElement;
      row.querySelectorAll('.bx-seg').forEach((x) => { x.classList.toggle('is-on', x === seg); x.setAttribute('aria-pressed', String(x === seg)); });
      this._syncSetupBest();
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'play') this._play();
    else if (act === 'howto') { this.screen = 'help'; this._showOnly('help'); }
    else if (act === 'helpClose') this._showSetup();
    else if (act === 'pause') { if (this.screen === 'game') this._pause(); else if (this.screen === 'paused') this._resume(); }
    else if (act === 'resume') this._resume();
    else if (act === 'quit') { if (this._quitAsked) this._toMenu(); else this._askQuit(true); }
    else if (act === 'menu') this._toMenu();
    else if (act === 'again') {
      if (this.screen === 'victory') { this.screen = 'game'; this._showOnly(null); this._goEndless(); this._start(); }
      else this._play();
    }
  }
  _fieldX(clientX) {
    const r = this.canvas.getBoundingClientRect();
    return (clientX - r.left) / (r.width || 1) * 600;
  }
  _pointerDown(e) {
    if (this.screen !== 'game') return;
    if (e.pointerType === 'mouse') {
      this.game.setTarget(this._fieldX(e.clientX));
      if (this.game.phase === 'serve') this.game.launch();
      return;
    }
    try { this.stage.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    this.pointer = { active: true, id: e.pointerId, sx: e.clientX, spx: this.game.paddleX, moved: 0, t: performance.now() };
  }
  _pointerMove(e) {
    if (this.screen !== 'game') return;
    if (e.pointerType === 'mouse') { this.game.setTarget(this._fieldX(e.clientX)); return; }
    const p = this.pointer;
    if (!p.active || e.pointerId !== p.id) return;
    const dx = e.clientX - p.sx;
    p.moved = Math.max(p.moved, Math.abs(dx));
    // Relative drag (the original's feel): the paddle follows the thumb's MOVEMENT, a little
    // faster than 1:1, so the thumb never has to sit on top of the paddle and hide the ball.
    this.game.setTarget(p.spx + dx / (this.game.fieldScale || 1) * 1.25);
  }
  _pointerUp(e) {
    const p = this.pointer;
    if (!p.active || e.pointerId !== p.id) return;
    if (e.type === 'pointerup' && p.moved < 12 && performance.now() - p.t < 320 && this.screen === 'game' && this.game.phase === 'serve') this.game.launch();
    p.active = false;
  }
  _keyDown(e) {
    const k = e.key;
    const inGame = this.screen === 'game';
    if (k === 'ArrowLeft' || k === 'a' || k === 'A') { this.game.keys.left = true; if (inGame) e.preventDefault(); }
    else if (k === 'ArrowRight' || k === 'd' || k === 'D') { this.game.keys.right = true; if (inGame) e.preventDefault(); }
    else if (k === ' ' || k === 'Spacebar') {
      if (e.target && e.target.closest && e.target.closest('button') && !inGame) return;
      if (inGame) { e.preventDefault(); if (this.game.phase === 'serve') this.game.launch(); else this._pause(); }
      else if (this.screen === 'paused') { e.preventDefault(); this._resume(); }
    }
    else if (k === 'p' || k === 'P' || k === 'Escape') { if (inGame) this._pause(); else if (this.screen === 'paused') this._resume(); }
  }
  _keyUp(e) {
    const k = e.key;
    if (k === 'ArrowLeft' || k === 'a' || k === 'A') this.game.keys.left = false;
    if (k === 'ArrowRight' || k === 'd' || k === 'D') this.game.keys.right = false;
  }

  // --- clock -----------------------------------------------------------------------------------
  _start() {
    if (this.raf || document.hidden) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame((n) => this._frame(n));
  }
  _stop() { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; }
  _frame(now) {
    this.raf = 0;
    if (instance !== this) return;
    let dt = Math.max(0, (now - this.last) / 1000); this.last = now;   // a rAF stamp can predate _start()
    if (dt > 0.05) dt = 0.05;
    if (this.screen !== 'paused') this.game.update(dt);
    this.game.render(this.touch);
    this._keepRun(false);
    if (this._comboT > 0) { this._comboT -= dt; if (this._comboT <= 0) this.comboEl.classList.remove('is-on'); }
    // A paused game draws its frame and stops: nothing moves, so there is nothing to redraw.
    if (this.screen === 'paused') return;
    this.raf = requestAnimationFrame((n) => this._frame(n));
  }

  destroy() {
    this._finishRun(false);
    this._stop();
    document.removeEventListener('keydown', this._onKey);
    document.removeEventListener('keyup', this._onKeyUp);
    document.removeEventListener('visibilitychange', this._onVis);
    window.removeEventListener('pagehide', this._onHide);
    if (this.reduceMQ.removeEventListener) this.reduceMQ.removeEventListener('change', this._onReduce);
    if (this._offResize) this._offResize();
    if (this._ro) this._ro.disconnect();
    if (this._offLang) this._offLang();
    this.host.innerHTML = '';
  }
}

export function init(container) {
  if (instance) destroy();
  instance = new BrickBlitzUI(container);
}
export function destroy() {
  if (!instance) return;
  const i = instance;
  instance = null;
  i.destroy();
}
/** Literal meaning: a live run (playing or paused) would be lost by leaving. */
export function isInProgress() {
  return !!(instance && instance.runActive && (instance.screen === 'game' || instance.screen === 'paused'));
}
/** The hub covers the game (Leave? dialog, a sideways phone): pause, as when the app is hidden (2026-11-12). */
export function onCovered() { try { if (instance && instance.screen === 'game') instance._pause(); } catch (err) { console.warn('[brick] pause', err); } }
export default { init, destroy, isInProgress, onCovered };

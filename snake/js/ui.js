// snake/js/ui.js — Snake's DOM shell: setup screen, canvas render loop, input (swipe + keys),
// pause, game-over modal, stats. The engine (game.js) owns all rules; this file owns the clock.
//
// FIRST GAME BUILT ON THE SHARED i18n LAYER (js/i18n.js) and the reference implementation for it:
// strings live in ./strings.js ({en, es}), every user-visible string goes through t() AT RENDER
// TIME, and a language switch re-renders the current screen via onLangChange (unsubscribed in
// destroy()). See root CLAUDE.md "Adding a game" item 9.
//
// isInProgress(): the LITERAL meaning (no mid-run resume, same class as Connect Four/Ball Run):
// true while a run is live and not over, so the hub confirms before navigating away.

import { Game, COLS, ROWS, TICK_MS, DIFFS, asGame } from './game.js';
import { STRINGS } from './strings.js';
import { makeT, onLangChange } from '../../js/i18n.js';
import { recordSnake, loadStats, withMode } from '../../js/game-stats.js';
import { loadProfile } from '../../js/profile-store.js';
import { diffShapeSVG, tierOf } from '../../js/difficulty-tiers.js';

const t = makeT(STRINGS);
const SETTINGS_KEY = 'gamehub.snake.v1';

// The six on-screen D-pad looks (Matt-supplied reference images, 2026-07-23), recolored to the
// LCD theme's own palette rather than their reference colors. 'classic' is a 2-row cross (up
// alone on top, left/down/right below). 'compass' is Matt's own design: individual bordered
// squares like classic's, but a true 3-row layout (up alone / left+right / down alone) — the
// design he actually built, and the default. The remaining four are a true 4-way plus rendered
// as ONE unified shape instead of separate buttons, which is why they need their own
// grid-template-areas below (see snake.css) same as 'compass'.
const DPAD_STYLES = [
  { id: 'classic', labelKey: 'dpad_classic' },
  { id: 'compass', labelKey: 'dpad_compass' },
  { id: 'circle', labelKey: 'dpad_circle' },
  { id: 'gamepad', labelKey: 'dpad_gamepad' },
  { id: 'solid', labelKey: 'dpad_solid' },
  { id: 'solidArrows', labelKey: 'dpad_solid_arrows' },
];
const DPAD_STYLE_IDS = DPAD_STYLES.map((s) => s.id);
const DEFAULT_DPAD_STYLE = 'compass';
// The pad's feel (2026-11-16): a press inside this share of the pad's width from a cross's
// centre is no arrow; a slide must be this much nearer the new arrow; a lit arrow stays lit this long.
const CENTER_DEAD = 0.07;
const SLIDE_PX = 10;
const PRESS_MIN_MS = 110;

function readJSON(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } }
function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); }
  catch (err) { console.error('[snake] settings save failed', err); }
}

/** Last-used settings beat profile (skill 1/2/3 -> easy/medium/hard) beat the default.
 *  `walls` is additive (2026-07-23): an existing save without it reads as 'on', same as before. */
function loadSettings() {
  const saved = readJSON(SETTINGS_KEY);
  const dpadStyle = saved && DPAD_STYLE_IDS.includes(saved.dpadStyle) ? saved.dpadStyle : DEFAULT_DPAD_STYLE;
  const walls = saved && saved.walls === 'off' ? 'off' : 'on';
  if (saved && DIFFS.includes(saved.difficulty)) return { difficulty: saved.difficulty, dpadStyle, walls };
  let skillDiff = null;
  try {
    const p = loadProfile();
    const skill = p && p.opponents && p.opponents[0] ? p.opponents[0].skill : null;
    skillDiff = skill === 1 ? 'easy' : skill === 3 ? 'hard' : skill === 2 ? 'medium' : null;
  } catch { /* no profile is fine */ }
  return { difficulty: skillDiff || 'medium', dpadStyle, walls };
}

/** The pad's inner cells: `tag` is 'button' for the real, interactive pad, or 'span' for the
 *  decorative preview swatches on the setup screen (a <button> can't nest another <button>). */
function padCellsHTML(tag, withAria) {
  const attr = (dir) => withAria
    ? `data-dir="${dir}" aria-label="${t(`aria_${dir}`)}"` : 'aria-hidden="true"';
  return `
    <${tag} class="sn-padbtn sn-pad-up" ${attr('up')}><span class="sn-pad-glyph">▲</span></${tag}>
    <${tag} class="sn-padbtn sn-pad-left" ${attr('left')}><span class="sn-pad-glyph">◀</span></${tag}>
    <${tag} class="sn-padbtn sn-pad-down" ${attr('down')}><span class="sn-pad-glyph">▼</span></${tag}>
    <${tag} class="sn-padbtn sn-pad-right" ${attr('right')}><span class="sn-pad-glyph">▶</span></${tag}>
    <span class="sn-pad-mid" aria-hidden="true"></span>`;
}

function bestFor(diff) {
  try {
    const sn = (loadStats().games.snake || {}).sn || {};
    return (sn.bestLenByDiff || {})[diff] | 0;
  } catch { return 0; }
}

let instance = null;

class SnakeUI {
  constructor(container) {
    this.root = container;
    this.settings = loadSettings();
    this.game = null;
    this.timer = null;
    this.started = false;        // first steering input starts the clock (classic "ready" state)
    this.paused = false;
    this.recorded = false;
    this._ensureCss();
    this._onKey = (e) => this._handleKey(e);
    this._onVis = () => { if (document.hidden) this._pause(); };
    // Scroll-leak guard (Matt: "I accidentally scrolled a bit while playing Snake"): a vertical
    // drag starting on the D-pad backdrop, the gaps between its buttons, or drifting off a held
    // button could pan the page mid-run even with the board's own touch-action:none. Non-passive
    // so preventDefault actually blocks the scroll; only acts while a run is genuinely live.
    //
    // Bound to THIS GAME'S ROOT, not to `document` (2026-08-02, the hub-wide sluggishness pass). A
    // non-passive touchmove listener on `document` tells the browser that ANY touch scroll anywhere
    // on the page might be cancelled, so it must stop compositor-thread scrolling and wait for this
    // JS to run first - for every scroll, on every screen, for as long as Snake is mounted. That is
    // a page-wide scrolling tax paid to guard one game's board. Scoping it to the root costs
    // nothing in coverage: a touchmove is dispatched at the element the touch STARTED on and
    // bubbles from there, so every drag this guard was written for (starting on the pad backdrop,
    // in the gaps, or sliding off a held button - all inside the root) still reaches it, and a drag
    // that starts outside the game was never meant to be blocked.
    this._onTouchMove = (e) => {
      if (this.screen === 'game' && this.game && !this.game.over && this.started && !this.paused) {
        e.preventDefault();
      }
    };
    document.addEventListener('keydown', this._onKey);
    document.addEventListener('visibilitychange', this._onVis);
    this.root.addEventListener('touchmove', this._onTouchMove, { passive: false });
    this._offLang = onLangChange(() => this._rerenderForLang());
    this.renderSetup();
  }

  _ensureCss() {
    const href = new URL('../css/snake.css', import.meta.url).href;
    if (![...document.styleSheets].some((s) => s.href === href) &&
        !document.querySelector(`link[href="${href}"]`)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet'; link.href = href;
      document.head.appendChild(link);
    }
  }

  // --- setup -----------------------------------------------------------------------------------
  renderSetup() {
    this._stopLoop();
    this.game = null;
    this.screen = 'setup';
    const d = this.settings.difficulty;
    const dp = this.settings.dpadStyle;
    const w = this.settings.walls;
    const diffBtn = (id, label) => `
      <button type="button" class="sn-seg${d === id ? ' is-on' : ''}" data-diff="${id}"
        aria-pressed="${d === id}">${diffShapeSVG(tierOf(id))}${label}</button>`;
    const wallsBtn = (id, label) => `
      <button type="button" class="sn-seg${w === id ? ' is-on' : ''}" data-walls="${id}"
        aria-pressed="${w === id}">${label}</button>`;
    const dpadOption = (style) => `
      <button type="button" class="sn-dpad-option${dp === style.id ? ' is-on' : ''}" data-dpad="${style.id}"
        aria-pressed="${dp === style.id}" aria-label="${t(style.labelKey)}">
        <span class="sn-dpad-swatch">
          <span class="sn-pad sn-pad--${style.id} sn-pad--mini" aria-hidden="true">${padCellsHTML('span', false)}</span>
        </span>
        <span class="sn-dpad-label">${t(style.labelKey)}</span>
      </button>`;
    this.root.innerHTML = `
      <div class="sn-root">
        <div class="sn-setup">
          <h2 class="sn-title">${t('title')}</h2>
          <p class="sn-tag">${t('tagline')}</p>
          <div class="sn-field">
            <span class="sn-label">${t('difficulty')}</span>
            <div class="sn-segrow" role="group" aria-label="${t('difficulty')}">
              ${diffBtn('easy', t('diff_easy'))}${diffBtn('medium', t('diff_medium'))}${diffBtn('hard', t('diff_hard'))}
            </div>
          </div>
          <div class="sn-field">
            <span class="sn-label">${t('walls')}</span>
            <div class="sn-segrow" role="group" aria-label="${t('walls')}">
              ${wallsBtn('on', t('walls_on'))}${wallsBtn('off', t('walls_off'))}
            </div>
          </div>
          <div class="sn-field">
            <span class="sn-label">${t('dpad_style')}</span>
            <p class="sn-dpad-hint">${t('dpad_style_hint')}</p>
            <div class="sn-dpad-options" role="group" aria-label="${t('aria_dpad_style_group')}">
              ${DPAD_STYLES.map(dpadOption).join('')}
            </div>
          </div>
          <button type="button" class="sn-play" data-role="play">${t('play')}</button>
          <button type="button" class="sn-howto" data-role="howto">${t('howto')}</button>
        </div>
      </div>`;
    this.root.querySelectorAll('.sn-segrow').forEach((row) => {
      row.addEventListener('click', (e) => {
        const b = e.target.closest('[data-diff], [data-walls]');
        if (!b || !row.contains(b)) return;
        if (b.dataset.diff) { this.settings.difficulty = b.dataset.diff; }
        else { this.settings.walls = b.dataset.walls; }
        saveSettings(this.settings);
        row.querySelectorAll('.sn-seg').forEach((x) =>
          { x.classList.toggle('is-on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
      });
    });
    this.root.querySelector('.sn-dpad-options').addEventListener('click', (e) => {
      const b = e.target.closest('[data-dpad]');
      if (!b) return;
      this.settings.dpadStyle = b.dataset.dpad;
      saveSettings(this.settings);
      this.root.querySelectorAll('.sn-dpad-option').forEach((x) =>
        { x.classList.toggle('is-on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
    });
    this.root.querySelector('[data-role="play"]').addEventListener('click', () => this.startRun());
    this.root.querySelector('[data-role="howto"]').addEventListener('click', () => this.openHelp());
  }

  openHelp() {
    // The repo's how-to-play pattern (docs/BUILDING-A-GAME.md): goal, the one non-obvious mechanic
    // (here: controls + solid walls), a concrete "X = Y" example. Everyone knows Snake; no more.
    const host = document.createElement('div');
    host.className = 'sn-root sn-help-overlay';
    host.innerHTML = `
      <div class="sn-scrim" data-role="close"></div>
      <div class="sn-help" role="dialog" aria-modal="true" aria-label="${t('aria_help')}">
        <button type="button" class="sn-x" data-role="close" aria-label="${t('aria_close')}">✕</button>
        <p class="sn-help-goal"><strong>${t('help_goal')}</strong></p>
        <svg class="sn-help-art" viewBox="0 0 200 70" aria-hidden="true">
          <rect x="4" y="4" width="192" height="62" rx="6" fill="none" stroke="currentColor" stroke-width="3"/>
          <rect x="30" y="30" width="12" height="12" fill="currentColor"/>
          <rect x="44" y="30" width="12" height="12" fill="currentColor"/>
          <rect x="58" y="30" width="12" height="12" fill="currentColor"/>
          <path d="M 76 36 h 34" stroke="currentColor" stroke-width="3" fill="none"/>
          <path d="M 110 36 q 14 0 14 14 v 4" stroke="currentColor" stroke-width="3" fill="none"/>
          <path d="M 118 48 l 6 9 l 6 -9" fill="currentColor"/>
          <circle cx="160" cy="52" r="7" fill="none" stroke="currentColor" stroke-width="3"/>
        </svg>
        <p class="sn-help-line">${t('help_controls')}</p>
        <p class="sn-help-line">${t('help_walls')}</p>
      </div>`;
    host.addEventListener('click', (e) => { if (e.target.closest('[data-role="close"]')) host.remove(); });
    document.body.appendChild(host);
  }

  // --- run -------------------------------------------------------------------------------------
  startRun() {
    this.screen = 'game';
    this.game = new Game(this.settings.difficulty, Math.random, this.settings.walls === 'off');
    this.started = false;
    this.paused = false;
    this.recorded = false;
    this.padUses = 0; this.swipeUses = 0; this.keyUses = 0; this._pauseN = 0; this._runT0 = 0;
    this._inp = []; this._inpCut = 0;   // private play log (2026-11-25): every steer press, `<ms since start><p|s|k><u|d|l|r>[x = refused]`
    this.best = bestFor(this.settings.difficulty);
    this.root.innerHTML = `
      <div class="sn-root">
        <div class="sn-game">
          <div class="sn-hud">
            <span class="sn-hud-cell">${t('score')} <b data-role="score">0</b></span>
            <span class="sn-hud-cell">${t('length')} <b data-role="len">${this.game.length}</b></span>
            <span class="sn-hud-cell">${t('best')} <b data-role="best">${this.best || '—'}</b></span>
          </div>
          <div class="sn-boardwrap" data-role="boardwrap">
            <canvas class="sn-canvas" data-role="canvas" aria-label="${t('aria_board')}"></canvas>
            <div class="sn-overlay" data-role="overlay"><span>${t('tap_to_start')}</span></div>
          </div>
          <div class="sn-pad sn-pad--${this.settings.dpadStyle}" data-role="pad" aria-label="${t('aria_board')}">
            ${padCellsHTML('button', true)}
          </div>
        </div>
      </div>`;
    this.canvas = this.root.querySelector('[data-role="canvas"]');
    this.overlay = this.root.querySelector('[data-role="overlay"]');
    this.pad = this.root.querySelector('[data-role="pad"]');
    this._sizeCanvas();
    this._centerGame();
    this._draw();
    const wrap = this.root.querySelector('[data-role="boardwrap"]');
    let touch = null;
    wrap.addEventListener('touchstart', (e) => {
      const p = e.changedTouches[0];
      touch = { x: p.clientX, y: p.clientY };
      if (this.paused) this._resume();
    }, { passive: true });
    wrap.addEventListener('touchend', (e) => {
      if (!touch) return;
      const p = e.changedTouches[0];
      const dx = p.clientX - touch.x, dy = p.clientY - touch.y;
      touch = null;
      if (Math.abs(dx) < 18 && Math.abs(dy) < 18) return;        // a tap, not a swipe
      this.swipeUses = (this.swipeUses | 0) + 1;
      this._steer(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up'), 's');
    }, { passive: true });
    wrap.addEventListener('click', () => { if (this.paused) this._resume(); });
    this._wirePad();
  }

  /** The D-pad (2026-11-16, Matt: "build 1-3"):
   *  1. The WHOLE pad is live. A press goes to the arrow whose centre is nearest, so the corners
   *     and the middle of a cross (64% of it was dead before) turn the snake too. Only a press in
   *     the very middle of a cross (no nearest arrow) does nothing.
   *  2. Slide to steer: the pointer is captured, so rolling a thumb onto another arrow turns
   *     without lifting. A slide must be clearly nearer the new arrow (SLIDE_PX), and passing
   *     through the middle keeps the last turn, so a thumb resting on a border never wobbles.
   *  3. The pressed arrow lights up the same way on every style (`.is-press`), held at least
   *     PRESS_MIN_MS so a quick tap is still seen. Keys light it up too. */
  _wirePad() {
    const pad = this.pad;
    if (!pad) return;
    const btns = [...pad.querySelectorAll('[data-dir]')];
    const nearest = (x, y, cur) => {
      const r = pad.getBoundingClientRect();
      const cross = this.settings.dpadStyle !== 'classic';
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      if (cross && Math.hypot(x - cx, y - cy) < r.width * CENTER_DEAD) return null;
      let best = null, bd = Infinity, curD = Infinity;
      for (const b of btns) {
        const q = b.getBoundingClientRect();
        const d = Math.hypot(x - (q.left + q.width / 2), y - (q.top + q.height / 2));
        if (d < bd) { bd = d; best = b.dataset.dir; }
        if (b.dataset.dir === cur) curD = d;
      }
      if (cur && best !== cur && curD - bd < SLIDE_PX) return cur;
      return best;
    };
    let held = null;      // { id, dir } while a finger or the mouse is down on the pad
    const press = (dir) => {
      if (!dir || (held && held.dir === dir)) return;
      if (held) held.dir = dir;
      this.padUses = (this.padUses | 0) + 1;
      this._lightPad(dir, true);
      this._steer(dir, 'p');
    };
    pad.addEventListener('pointerdown', (e) => {
      e.preventDefault();                    // keep focus/scroll side effects off the board
      try { pad.setPointerCapture(e.pointerId); } catch { /* an old browser: no slide, taps still work */ }
      held = { id: e.pointerId, dir: null };
      press(nearest(e.clientX, e.clientY, null));
    });
    pad.addEventListener('pointermove', (e) => {
      if (!held || held.id !== e.pointerId) return;
      press(nearest(e.clientX, e.clientY, held.dir));
    });
    const lift = (e) => {
      if (!held || held.id !== e.pointerId) return;
      held = null;
      this._lightPad(null, false);
    };
    pad.addEventListener('pointerup', lift);
    pad.addEventListener('pointercancel', lift);
    pad.addEventListener('lostpointercapture', lift);
  }

  /** Lights one arrow (`on`) or lets the lit one go out, never sooner than PRESS_MIN_MS. */
  _lightPad(dir, on) {
    if (!this.pad) return;
    clearTimeout(this._padTimer);
    const set = (d) => this.pad && this.pad.querySelectorAll('[data-dir]').forEach((b) => b.classList.toggle('is-press', b.dataset.dir === d));
    if (on) { this._padLitAt = performance.now(); set(dir); return; }
    const wait = Math.max(0, PRESS_MIN_MS - (performance.now() - (this._padLitAt || 0)));
    this._padTimer = setTimeout(() => set(null), wait);
  }

  _sizeCanvas() {
    const wrap = this.canvas.parentElement;
    const cw = wrap.clientWidth || 320;
    // Pass 1: a width-bound guess (COLS already fills the width before ROWS needs the height on
    // ordinary phones) — enough to lay out a real pad+HUD so pass 2 can measure their ACTUAL
    // footprint instead of assuming a fixed budget (which went stale the moment the pad's own
    // size caps changed, and left dead space whenever the true footprint was smaller).
    this._applyBoardSize(Math.max(10, Math.floor(cw / COLS)));
    if (this.pad) {
      const bottomMargin = 16;
      const overflow = this.pad.getBoundingClientRect().bottom - ((window.innerHeight || 640) - bottomMargin);
      if (overflow > 0) {
        // The pad's real bottom edge runs past the viewport — shrink the board (and re-derive
        // the pad from it) until it fits, never letting the D-pad go off-screen.
        const availH = Math.max(200, (this.cell * ROWS) - overflow);
        this._applyBoardSize(Math.max(10, Math.min(this.cell, Math.floor(availH / ROWS))));
      }
    }
  }

  _applyBoardSize(cell) {
    this.cell = cell;
    const w = this.cell * COLS, h = this.cell * ROWS;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = w * dpr; this.canvas.height = h * dpr;
    this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px';
    this.ctx = this.canvas.getContext('2d');
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._sizePad(w);
  }

  /** Ties the pad's footprint to the board it actually rendered at, instead of a fixed px
   *  value: a static size looked right on an ordinary phone but left the pad tiny and
   *  stranded under an oversized board on a wide/tall window, since it never scaled with it.
   *  'classic' stays a rectangle (width tracks the board, capped); the four true-cross styles
   *  must stay perfectly square, so both width and height are set together. */
  _sizePad(boardWidth) {
    if (!this.pad) return;
    if (this.settings.dpadStyle === 'classic') {
      this.pad.style.width = Math.max(260, Math.min(340, boardWidth)) + 'px';
      this.pad.style.height = '';
    } else {
      const size = Math.max(180, Math.min(260, Math.round(boardWidth * 0.78)));
      this.pad.style.width = size + 'px';
      this.pad.style.height = size + 'px';
    }
  }

  /** The board is width-bound on almost every phone (COLS=15 already fills the width before
   *  ROWS=17 needs the height), so extra vertical room on a tall device was never going to the
   *  board — it just piled up as dead space below the pad, which read as "the pad is stuck near
   *  the top." Split any real leftover space so the whole board+pad group sits centered instead. */
  _centerGame() {
    const game = this.root.querySelector('.sn-game');
    if (!game) return;
    game.style.marginTop = '';
    const rect = game.getBoundingClientRect();
    const leftover = (window.innerHeight || 640) - rect.top - rect.height;
    if (leftover > 32) {
      const margin = Math.floor(leftover / 2);
      game.style.marginTop = margin + 'px';
      // _sizeCanvas() already sized the board to fill the vertical budget down to the pad's real
      // bottom edge, so any leftover here is genuinely spare (width-bound) space — but never let
      // centering push the pad's bottom edge off-screen.
      if (this.pad && this.pad.getBoundingClientRect().bottom > (window.innerHeight || 640) - 8) {
        game.style.marginTop = '';
      }
    }
  }

  _steer(dir, src = '?') {
    if (!this.game || this.game.over) return;
    if (this.paused) { this._resume(); return; }
    const ok = asGame(() => this.game.setDirection(dir));
    try {
      if (this._inp && this._inp.length < 900) this._inp.push(`${this._runT0 ? Date.now() - this._runT0 : 0}${src}${String(dir)[0]}${ok ? '' : 'x'}`);
      else this._inpCut = (this._inpCut | 0) + 1;
    } catch { /* the log never stops a run */ }
    if (!this.started) {
      this.started = true; this._runT0 = Date.now();
      this.overlay.hidden = true;
      this._startLoop();
    }
  }

  _handleKey(e) {
    if (this.screen !== 'game') return;
    const map = {
      ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
      w: 'up', s: 'down', a: 'left', d: 'right', W: 'up', S: 'down', A: 'left', D: 'right',
    };
    const dir = map[e.key];
    if (!dir) return;
    e.preventDefault();
    this.keyUses = (this.keyUses | 0) + 1;
    this._lightPad(dir, true);
    this._lightPad(null, false);
    this._steer(dir, 'k');
  }

  _startLoop() {
    this._stopLoop();
    this.timer = setInterval(() => this._tick(), TICK_MS[this.settings.difficulty]);
  }
  _stopLoop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } }

  _pause() {
    if (this.screen !== 'game' || !this.started || this.paused || (this.game && this.game.over)) return;
    this.paused = true; this._pauseN = (this._pauseN | 0) + 1;
    this._stopLoop();
    if (this.overlay) {
      this.overlay.innerHTML = `<span>${t('paused')}</span><span class="sn-sub">${t('tap_to_resume')}</span>`;
      this.overlay.hidden = false;
    }
  }
  _resume() {
    if (!this.paused) return;
    this.paused = false;
    if (this.overlay) this.overlay.hidden = true;
    this._startLoop();
  }

  _tick() {
    const r = asGame(() => this.game.step());
    this._draw();
    if (r.moved || r.over) {
      this.root.querySelector('[data-role="score"]').textContent = this.game.score;
      this.root.querySelector('[data-role="len"]').textContent = this.game.length;
    }
    if (r.over) this._endRun();
  }

  _endRun() {
    this._stopLoop();
    // Record ONCE per run, before showing the modal, so a fast "play again" can't skip it.
    if (!this.recorded) {
      this.recorded = true;
      try { withMode(() => ({ walls: this.settings.walls === 'off' ? 'off' : 'on' }), this.settings.difficulty, () => recordSnake(this.game.length, this.settings.difficulty, this.settings.walls), () => ({ hi: this.game.length | 0, log: () => ({ ...this.game.privateLog(), pauses: this._pauseN | 0, ms: this._runT0 ? Date.now() - this._runT0 : null, diff: this.settings.difficulty, inp: (this._inp || []).join(' '), ...(this._inpCut ? { inpCut: this._inpCut } : {}) }), detail: () => ({ pad: this.settings.dpadStyle, padTaps: this.padUses | 0, swipes: this.swipeUses | 0, keys: this.keyUses | 0 }) })); }
      catch (err) { console.error('[snake] stats record failed — this run is not counted', err); }
    }
    const newBest = this.game.length > this.best;
    const modal = document.createElement('div');
    modal.className = 'sn-modal';
    modal.innerHTML = `
      <div class="sn-modal-card" role="dialog" aria-modal="true" aria-label="${t('game_over')}">
        <button type="button" class="sn-x" data-role="close" aria-label="${t('aria_close')}">✕</button>
        <h3 class="sn-modal-h">${this.game.won ? t('you_won') : t('game_over')}</h3>
        <p class="sn-modal-line">${t('final_length', { len: this.game.length })}${newBest ? ` · <b>${t('new_best')}</b>` : ''}</p>
        <div class="sn-modal-actions">
          <button type="button" class="sn-play" data-role="again">${t('play_again')}</button>
          <button type="button" class="sn-howto" data-role="setup">${t('change_setup')}</button>
        </div>
      </div>`;
    modal.addEventListener('click', (e) => {
      if (e.target.closest('[data-role="again"]')) { modal.remove(); this.startRun(); }
      else if (e.target.closest('[data-role="setup"]')) { modal.remove(); this.renderSetup(); }
      else if (e.target.closest('[data-role="close"]')) modal.remove();   // X: dismiss, no forced rematch
    });
    this.root.querySelector('.sn-boardwrap').appendChild(modal);
  }

  // --- render ----------------------------------------------------------------------------------
  _draw() {
    const c = this.ctx, cell = this.cell;
    // Classic LCD look: pale green screen, dark "pixel" segments. The snake is SQUARE cells and
    // the food is a hollow CIRCLE — different shapes, so the two never rely on hue alone
    // (colorblind-safe rule, root CLAUDE.md).
    c.fillStyle = '#c9dd9a';
    c.fillRect(0, 0, cell * COLS, cell * ROWS);
    c.fillStyle = '#28340f';
    for (const seg of this.game.body) {
      c.fillRect(seg.x * cell + 1, seg.y * cell + 1, cell - 2, cell - 2);
    }
    const head = this.game.body[0];
    c.fillStyle = '#c9dd9a';   // a pinprick "eye" so the head reads at a glance
    c.fillRect(head.x * cell + Math.floor(cell / 2) - 1, head.y * cell + Math.floor(cell / 2) - 1, 2, 2);
    if (this.game.food) {
      const f = this.game.food;
      c.fillStyle = '#a8462f';   // muted brick red accent (2026-07-25, Matt opted in): still
                                 // reads on the pale LCD green, distinct hue from the snake's
                                 // dark pixels, shape (filled circle) unchanged as the primary cue
      c.beginPath();
      c.arc(f.x * cell + cell / 2, f.y * cell + cell / 2, cell / 2 - 1.5, 0, Math.PI * 2);
      c.fill();
    }
  }

  _rerenderForLang() {
    // Setup rebuilds wholesale; a live run just relabels its DOM chrome (the canvas has no text).
    if (this.screen === 'setup') { this.renderSetup(); return; }
    if (this.screen === 'game') {
      const cells = this.root.querySelectorAll('.sn-hud-cell');
      if (cells.length === 3) {
        cells[0].firstChild.textContent = t('score') + ' ';
        cells[1].firstChild.textContent = t('length') + ' ';
        cells[2].firstChild.textContent = t('best') + ' ';
      }
      if (this.overlay && !this.overlay.hidden && !this.started) {
        this.overlay.innerHTML = `<span>${t('tap_to_start')}</span>`;
      }
      const pad = this.root.querySelector('[data-role="pad"]');
      if (pad) {
        pad.setAttribute('aria-label', t('aria_board'));
        ['up', 'down', 'left', 'right'].forEach((dir) => {
          const b = pad.querySelector(`[data-dir="${dir}"]`);
          if (b) b.setAttribute('aria-label', t(`aria_${dir}`));
        });
      }
    }
  }

  destroy() {
    this._stopLoop();
    clearTimeout(this._padTimer);
    document.removeEventListener('keydown', this._onKey);
    document.removeEventListener('visibilitychange', this._onVis);
    this.root.removeEventListener('touchmove', this._onTouchMove);
    if (this._offLang) this._offLang();
    document.querySelectorAll('.sn-help-overlay').forEach((n) => n.remove());
    this.root.innerHTML = '';
    this.game = null;
  }
}

export function init(container) {
  if (instance) instance.destroy();
  instance = new SnakeUI(container);
}
export function destroy() {
  if (instance) { instance.destroy(); instance = null; }
}
export function isInProgress() {
  return !!(instance && instance.screen === 'game' && instance.started &&
    instance.game && !instance.game.over);
}
/** The hub covers the game (Leave? dialog, a sideways phone): pause, as when the app is hidden (2026-11-12). */
export function onCovered() { try { if (instance) instance._pause(); } catch (err) { console.warn('[snake] pause', err); } }
export default { init, destroy, isInProgress, onCovered };

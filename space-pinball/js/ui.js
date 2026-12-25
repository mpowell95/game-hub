// space-pinball/js/ui.js - Pinball's DOM shell: the setup card (over the table's attract demo, the
// robot playing), the dot-matrix display, the pause / game-over / how-to-play cards, input, the
// clock, and stats. The rules are game.js, the ball's world physics.js, the picture render.js.
//
// isInProgress(): the LITERAL meaning (no mid-game resume, the same class as Brick Breaker and Snake):
// true while a game is live or paused, so the hub confirms before leaving. A game left with points on
// the board is still RECORDED (destroy() finishes it), so a back tap never loses a score.
//
// Input: a touch on the LEFT half of the screen is the left flipper, the RIGHT half the right one
// (each touch tracked by its pointer id, so both thumbs work at once). While the ball waits on the
// plunger, the right half pulls the plunger instead: hold, let go to launch. Keys: Left / Z / left
// Shift, Right / M / slash / right Shift, Space / Down / Enter for the plunger, P or Escape pauses.

import { createGame, DIFFS, TUNING, fmt } from './game.js';
import { createLanesGame, LANES_TUNING } from './game-lanes.js';
import { LANES } from './table-lanes.js';
import { createRenderer } from './render.js';
import { createDmd } from './dmd.js';
import { TABLE, W, H } from './table.js';
import { STRINGS } from './strings.js';
import { makeT, onLangChange } from '../../js/i18n.js';
import { onViewportResize } from '../../js/viewport.js';
import { recordResult, loadStats, withMode } from '../../js/game-stats.js';
import { diffShapeSVG, tierOf } from '../../js/difficulty-tiers.js';
import { exposeSeam } from '../../js/seams.js';

const t = makeT(STRINGS);
const STATS_ID = 'spacepinball';
const SETTINGS_KEY = 'gamehub.spacepinball.v1';
// The table is the mode (2026-12-25): Nebula's results were always { t: 'nebula' }; Strike Lanes' are { t: 'lanes' }, so a
// bowling score (0-300) is never filed with Nebula's points. TABLES[0] is the default.
const TABLES = ['lanes', 'nebula'];
const LANES_KEY = 't=lanes';

function readJSON(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } }
function loadSettings() {
  const s = readJSON(SETTINGS_KEY) || {};
  return { difficulty: DIFFS.includes(s.difficulty) ? s.difficulty : 'medium', helped: !!s.helped, coached: Math.max(0, s.coached | 0),
    table: TABLES.includes(s.table) ? s.table : TABLES[0] };
}
/** Coaching lines showed in a device's first 5 games (2026-12-22, Matt: "#3 probably makes sense"); OFF from 2026-12-23
 *  (Matt: "really did not like the popups"). 0 = never shown. The game still names each moment (game.js coach()). */
const COACH_GAMES = 0;
const COACH_MS = 3200;
function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (err) { console.error('[pinball] settings save failed', err); }
}
/** The best score at a difficulty on a table, read from the shared stats store (its byMode best), never a
 *  local high-score table: one home for a score. Strike Lanes reads only its own mode; Nebula reads every other mode
 *  (its 't=nebula', and anything filed under '?'), exactly what it read before Strike Lanes came (THE LAW rule 1). */
function bestFor(diff, table = 'nebula') {
  try {
    const g = (loadStats().games || {})[STATS_ID] || {};
    let best = 0;
    for (const [key, m] of Object.entries(g.byMode || {})) {
      if ((key === LANES_KEY) !== (table === 'lanes')) continue;
      const b = m && m[diff]; if (b && +b.hi > best) best = +b.hi;
    }
    return best;
  } catch { return 0; }
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** The display's words: English call-outs from game.js, translated where strings.js has them. */
function tr(s) {
  if (s == null) return '';
  const str = String(s);
  if (/^dmd_/.test(str)) return t(str);
  const key = 'dmd:' + str;
  const v = t(key);
  if (v !== key) return v;
  const pin = /^(?:PIN (\d+)|(\d+) PINS?|\+(\d+) SEC)$/.exec(str);
  if (pin) return pin[1] ? t('dmd_pin_n', { n: pin[1] }) : pin[2] ? t(pin[2] === '1' ? 'dmd_pins_1' : 'dmd_pins_n', { n: pin[2] }) : t('dmd_secs_n', { n: pin[3] });
  const m = /^(LEVEL|LOCK|MISSION) (\d+)$/.exec(str);
  if (m) { const k = 'dmd:' + m[1]; const w = t(k); return (w !== k ? w : m[1]) + ' ' + m[2]; }
  const more = /^(\d+) MORE$/.exec(str);
  if (more) return t('dmd_more', { n: more[1] });
  return str;
}

// the table buttons' marks: a bowling pin (Strike Lanes) and a star (Nebula), so the choice never rests on colour
const PIN_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 2c1.7 0 2.4 1.4 2.1 3.1-.2 1-.9 1.7-.9 2.6 0 1.3 2.8 3.4 2.8 7.3 0 3.2-1.5 5.8-4 7h0c-2.5-1.2-4-3.8-4-7 0-3.9 2.8-6 2.8-7.3 0-.9-.7-1.6-.9-2.6C9.6 3.4 10.3 2 12 2z" fill="currentColor"/><path d="M9.6 8.6h4.8" stroke="#e0272f" stroke-width="1.6"/></svg>';
const STAR_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 2l2.9 6.6 7.1.6-5.4 4.7 1.6 7-6.2-3.7-6.2 3.7 1.6-7L2 9.2l7.1-.6z" fill="currentColor"/></svg>';
const X_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" fill="none"/></svg>';
const PAUSE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor"/></svg>';

/** How to play: a mini table, every shot an icon and one or two words, then three goal lines (2026-12-21: the labels
 *  now point at what each shot does; "Lock" sat on the drop targets, but the lock is at the scoop). */
function helpSVG() {
  const lab = (x, y, k, anchor = 'start') => `<text x="${x}" y="${y}" text-anchor="${anchor}" class="sp-hl">${esc(t(k))}</text>`;
  // the scoop's label on two lines ("Lock," / "Mission"), right-aligned to the wall
  const two = (x, y, k) => { const [a, b] = String(t(k)).split(/\s+(?=\S+$)/); return `<text x="${x}" y="${y}" text-anchor="end" class="sp-hl">${esc(a)}<tspan x="${x}" dy="18">${esc(b || '')}</tspan></text>`; };
  return `<svg class="sp-help-svg" viewBox="0 0 300 350" role="img" aria-hidden="true">
    <path d="M20 150 A130 130 0 0 1 280 150 L280 350 M20 150 L20 350" fill="none" stroke="#8d97ad" stroke-width="4"/>
    <g fill="#28e6ff"><circle cx="120" cy="62" r="7"/><circle cx="150" cy="58" r="7"/><circle cx="180" cy="62" r="7"/></g>
    ${lab(150, 40, 'help_lanes', 'middle')}
    <g fill="#e93dbb"><circle cx="120" cy="100" r="13"/><circle cx="180" cy="100" r="13"/><circle cx="150" cy="126" r="13"/></g>
    <path d="M120 151 Q134 146 146 151 Q134 156 120 151 Z" fill="rgba(255,190,80,.7)"/><circle cx="148" cy="151" r="6" fill="#ffd23c"/>
    ${lab(162, 155, 'help_comet')}
    <g fill="#ffd21f"><rect x="122" y="190" width="16" height="7"/><rect x="142" y="190" width="16" height="7"/><rect x="162" y="190" width="16" height="7"/></g>
    ${lab(126, 222, 'help_drops', 'middle')}
    <path d="M200 206 V188 Q210 180 220 188 V206" fill="none" stroke="#28e6ff" stroke-width="3"/>
    ${lab(210, 179, 'help_ramp', 'middle')}
    <circle cx="256" cy="196" r="9" fill="#000" stroke="#ff3cdc" stroke-width="2.5"/>
    ${two(256, 236, 'help_scoop')}
    <g><circle cx="112" cy="262" r="6" fill="#ffb020"/><circle cx="128" cy="262" r="6" fill="#28e6ff"/><circle cx="144" cy="262" r="6" fill="#aa6eff"/><circle cx="160" cy="262" r="6" fill="#ffd63c"/><circle cx="176" cy="262" r="6" fill="#ff3648"/></g>
    ${lab(144, 286, 'help_planets', 'middle')}
    <path d="M44 260 L44 130" stroke="#ff3cdc" stroke-width="3" fill="none"/>
    <path d="M28 120 L44 100 L60 120" stroke="#28e6ff" stroke-width="3" fill="none"/>
    ${lab(52, 240, 'help_orbit')}
    <g fill="#ff8a1f"><rect x="52" y="150" width="5" height="14"/><rect x="52" y="170" width="5" height="14"/><rect x="52" y="190" width="5" height="14"/></g>
    ${lab(64, 186, 'help_stand')}
    <path d="M138 346 L150 336 L162 346 M138 338 L150 328 L162 338" stroke="#28e6ff" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M98 318 L140 334" stroke="#e8243a" stroke-width="9" stroke-linecap="round"/>
    <path d="M202 318 L160 334" stroke="#e8243a" stroke-width="9" stroke-linecap="round"/>
    <rect x="262" y="226" width="12" height="118" fill="#1a1d29" stroke="#8d97ad"/>
    <path d="M268 256 l-5 -8 M268 256 l5 -8" stroke="#ffd23c" stroke-width="2.5" fill="none"/>
    ${lab(254, 312, 'help_skill', 'end')}
  </svg>`;
}

/** How to play, Strike Lanes (2026-12-25): the pins, the loop, the spare hole, and the top lanes, one or two words each. */
function helpLanesSVG() {
  const lab = (x, y, k, anchor = 'start') => `<text x="${x}" y="${y}" text-anchor="${anchor}" class="sp-hl">${esc(t(k))}</text>`;
  const pins = [];
  for (let row = 0; row < 4; row++) for (let i = 0; i <= row; i++) {
    const x = 170 + (i - row / 2) * 22, y = 186 - row * 18;
    pins.push(`<circle cx="${x}" cy="${y}" r="7.5" fill="#f6f2ea"/><circle cx="${x}" cy="${y}" r="4.4" fill="none" stroke="#e0272f" stroke-width="1.8"/>`);
  }
  return `<svg class="sp-help-svg" viewBox="0 0 300 350" role="img" aria-hidden="true">
    <path d="M20 150 A130 130 0 0 1 280 150 L280 350 M20 150 L20 350" fill="none" stroke="#8d97ad" stroke-width="4"/>
    <g fill="#28e6ff"><circle cx="128" cy="62" r="7"/><circle cx="158" cy="58" r="7"/><circle cx="188" cy="62" r="7"/></g>
    ${lab(158, 40, 'help_lanes_t', 'middle')}
    <g fill="#3d7be0"><circle cx="112" cy="96" r="12"/><circle cx="210" cy="96" r="12"/></g>
    ${pins.join('')}
    ${lab(170, 212, 'help_pins', 'middle')}
    <circle cx="170" cy="234" r="9" fill="#000" stroke="#ffd23c" stroke-width="3"/>
    ${lab(170, 266, 'help_spare', 'middle')}
    <path d="M44 270 L44 130" stroke="#28e6ff" stroke-width="3" fill="none"/>
    <path d="M28 120 L44 100 L60 120" stroke="#28e6ff" stroke-width="3" fill="none"/>
    ${lab(30, 296, 'help_loop')}
    <path d="M138 346 L150 336 L162 346 M138 338 L150 328 L162 338" stroke="#28e6ff" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M98 318 L140 334" stroke="#e8243a" stroke-width="9" stroke-linecap="round"/>
    <path d="M202 318 L160 334" stroke="#e8243a" stroke-width="9" stroke-linecap="round"/>
    <rect x="262" y="226" width="12" height="118" fill="#1a1d29" stroke="#8d97ad"/>
    <path d="M268 256 l-5 -8 M268 256 l5 -8" stroke="#ffd23c" stroke-width="2.5" fill="none"/>
  </svg>`;
}

let instance = null;

class PinballUI {
  constructor(container) {
    this.host = container;
    this.settings = loadSettings();
    this.screen = 'setup';           // setup | game | paused | over | help
    this.live = false;               // a real game is running (not the demo)
    this.recorded = false;
    this.raf = 0;
    this.last = 0;
    this.reduceMQ = matchMedia('(prefers-reduced-motion: reduce)');
    this.reduce = this.reduceMQ.matches;
    this._onReduce = (e) => { this.reduce = e.matches; if (this.renderer) this.renderer.reduce = e.matches; };
    if (this.reduceMQ.addEventListener) this.reduceMQ.addEventListener('change', this._onReduce);
    this.pointers = new Map();       // pointerId -> 'L' | 'R' | 'P'
    this.swipes = new Map();         // pointerId -> { x, y, t, done }: a quick swipe up nudges (2026-12-23)
    this.keys = { L: false, R: false, P: false };
    this._ensureCss();
    this._build();

    this.T = null;
    this._makeGame();
    this.renderer = createRenderer(this.canvas, this.T);
    this.renderer.reduce = this.reduce;
    this.dmd = createDmd(this.dmdCanvas);

    this._onKey = (e) => this._keyDown(e);
    this._onKeyUp = (e) => this._keyUp(e);
    this._onVis = () => { if (document.hidden) { this._releaseAll(); if (this.screen === 'game') this._pause(); this._stop(); } else this._start(); };
    this._onBlur = () => this._releaseAll();
    document.addEventListener('keydown', this._onKey);
    document.addEventListener('keyup', this._onKeyUp);
    document.addEventListener('visibilitychange', this._onVis);
    window.addEventListener('blur', this._onBlur);
    this._offResize = onViewportResize(() => this._layout());
    this._stageSize = '';
    this._ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      const k = this.stage.clientWidth + 'x' + this.stage.clientHeight + ':' + this.dmdBox.clientWidth;
      if (k !== this._stageSize) this._layout();
    }) : null;
    if (this._ro) { this._ro.observe(this.stage); this._ro.observe(this.dmdBox); }
    this._offLang = onLangChange(() => this._relabel());

    this.game.attract();
    this._layout();
    this._showSetup();
    this._start();
  }

  /** The table's rules (game.js for Nebula, game-lanes.js for Strike Lanes) and its geometry, from the setting. */
  _makeGame() {
    const lanes = this.settings.table === 'lanes';
    const hooks = {
      onDmd: (m) => this.dmd.show(m),
      onGameOver: (s) => this._gameOver(s),
      onFx: (type, d) => this._fx(type, d),
      onCoach: (id, v) => this._coach(id, v),
    };
    this.game = lanes ? createLanesGame(hooks) : createGame(hooks);
    this.T = lanes ? LANES : TABLE;
    if (this.renderer) this.renderer.setTable(this.T);
  }
  _ensureCss() {
    const href = new URL('../css/space-pinball.css', import.meta.url).href;
    if (![...document.styleSheets].some((s) => s.href === href) && !document.querySelector(`link[href="${href}"]`)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet'; link.href = href;
      document.head.appendChild(link);
    }
  }

  // --- DOM -------------------------------------------------------------------------------------
  _build() {
    this.host.innerHTML = `
      <div class="sp-root">
        <div class="sp-top">
          <div class="sp-dmd" data-role="dmdBox"><canvas class="sp-dmd-cv" role="img"></canvas></div>
          <button type="button" class="sp-ibtn" data-act="pause" data-la="pause">${PAUSE_SVG}</button>
        </div>
        <div class="sp-stage" data-role="stage">
          <div class="sp-table" data-role="table">
            <canvas class="sp-canvas" role="img"></canvas>
            <div class="sp-hints" data-role="hints" hidden>
              <span class="sp-hint sp-hint-l" data-l="hint_flip"></span>
              <span class="sp-hint sp-hint-r" data-l="hint_flip"></span>
              <span class="sp-hint sp-hint-p" data-l="hint_launch"></span>
            </div>
            <div class="sp-coach" data-role="coach" aria-live="polite" hidden></div>
          </div>
        </div>

        <div class="sp-ov sp-ov-setup" data-ov="setup">
          <div class="sp-card sp-setup">
            <h2 class="sp-logo" data-l="title"></h2>
            <div class="sp-segrow sp-tables" role="group" data-role="tables"></div>
            <div class="sp-segrow" role="group" data-role="diffs"></div>
            <button type="button" class="sp-mbtn" data-act="play"><span data-l="play"></span></button>
            <button type="button" class="sp-mbtn sp-alt" data-act="howto"><span data-l="howto"></span></button>
            <p class="sp-best" data-role="setupBest"></p>
          </div>
        </div>

        <div class="sp-ov" data-ov="pause" hidden>
          <div class="sp-card">
            <h2 class="sp-h2" data-l="paused"></h2>
            <button type="button" class="sp-mbtn" data-act="resume"><span data-l="resume"></span></button>
            <button type="button" class="sp-mbtn sp-alt" data-act="quit"><span data-l="quit"></span></button>
          </div>
        </div>

        <div class="sp-ov" data-ov="over" hidden>
          <div class="sp-card">
            <button type="button" class="sp-x" data-act="menu" data-la="aria_close">${X_SVG}</button>
            <h2 class="sp-h2" data-l="over_title"></h2>
            <p class="sp-score" data-role="overScore"></p>
            <div class="sp-card10" data-role="overCard" hidden></div>
            <p class="sp-record" data-role="overRecord" hidden></p>
            <p class="sp-best" data-role="overBest" hidden></p>
            <div class="sp-stats" data-role="overStats"></div>
            <button type="button" class="sp-mbtn" data-act="again"><span data-l="play_again"></span></button>
            <button type="button" class="sp-mbtn sp-alt" data-act="menu"><span data-l="menu"></span></button>
          </div>
        </div>

        <div class="sp-ov" data-ov="help" hidden>
          <div class="sp-card sp-help" role="dialog" aria-modal="true">
            <button type="button" class="sp-x" data-act="helpClose" data-la="aria_close">${X_SVG}</button>
            <h2 class="sp-h2" data-l="howto"></h2>
            <p class="sp-help-line" data-l="help_flip"></p>
            <p class="sp-help-line" data-l="help_launch"></p>
            <p class="sp-help-line" data-l="help_nudge"></p>
            <div data-role="helpSvg"></div>
            <p class="sp-help-goal" data-role="goal1"></p>
            <p class="sp-help-goal" data-role="goal2"></p>
            <p class="sp-help-goal" data-role="goal3"></p>
            <button type="button" class="sp-mbtn sp-alt" data-act="helpClose"><span data-l="help_close"></span></button>
          </div>
        </div>
        <p class="sp-sr" aria-live="polite" data-role="live"></p>
      </div>`;
    const q = (s) => this.host.querySelector(s);
    this.root = q('.sp-root');
    this.stage = q('[data-role="stage"]');
    this.tableEl = q('[data-role="table"]');
    this.canvas = q('.sp-canvas');
    this.dmdBox = q('[data-role="dmdBox"]');
    this.dmdCanvas = q('.sp-dmd-cv');
    this.hints = q('[data-role="hints"]');
    this.liveEl = q('[data-role="live"]');
    this.coachEl = q('[data-role="coach"]');
    this.ov = {};
    this.root.querySelectorAll('[data-ov]').forEach((el) => { this.ov[el.dataset.ov] = el; });

    this.root.addEventListener('click', (e) => this._click(e));
    // Flipper touches: pointer events on the whole root (the table and the margins round it), so a
    // thumb anywhere on its half flips. Buttons and cards are excluded in _pointerDown.
    this._onDown = (e) => this._pointerDown(e);
    this._onUp = (e) => this._pointerUp(e);
    this.root.addEventListener('pointerdown', this._onDown);
    this.root.addEventListener('pointerup', this._onUp);
    this._onMove = (e) => this._pointerMove(e);
    this.root.addEventListener('pointermove', this._onMove);
    this.root.addEventListener('pointercancel', this._onUp);
    this.root.addEventListener('lostpointercapture', this._onUp);
    // iOS: rapid taps must never start a text selection or a scroll (docs/BUILDING-A-GAME.md Part 0).
    this._onTouch = (e) => { if (this.screen === 'game' && !(e.target.closest && e.target.closest('button'))) e.preventDefault(); };
    this.root.addEventListener('touchstart', this._onTouch, { passive: false });
    this.root.addEventListener('touchmove', this._onTouch, { passive: false });
    this._onSel = (e) => { if (this.screen === 'game') e.preventDefault(); };
    this.root.addEventListener('selectstart', this._onSel);
    this._relabel();
  }

  _relabel() {
    this.root.querySelectorAll('[data-l]').forEach((el) => { el.textContent = t(el.dataset.l); });
    this.root.querySelectorAll('[data-la]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.la)); });
    this.canvas.setAttribute('aria-label', t('aria_canvas'));
    this.dmdCanvas.setAttribute('aria-label', t('aria_dmd'));
    const lanes = this.settings.table === 'lanes';
    this.root.querySelector('[data-role="helpSvg"]').innerHTML = lanes ? helpLanesSVG() : helpSVG();
    const goals = lanes ? [t('lanes_goal1', { n: LANES_TUNING[this.settings.difficulty].roll }), t('lanes_goal2'), t('lanes_goal3')]
      : [t('help_goal1'), t('help_goal2'), t('help_goal3')];
    goals.forEach((g, i) => { this.root.querySelector(`[data-role="goal${i + 1}"]`).textContent = g; });
    const tb = this.settings.table;
    this.root.querySelector('[data-role="tables"]').innerHTML = TABLES.map((id) => `
      <button type="button" class="sp-seg sp-tseg${tb === id ? ' is-on' : ''}" data-table="${id}" aria-pressed="${tb === id}">
        ${id === 'lanes' ? PIN_SVG : STAR_SVG}<span>${esc(t('table_' + id))}</span></button>`).join('');
    const d = this.settings.difficulty;
    const row = this.root.querySelector('[data-role="diffs"]');
    row.innerHTML = DIFFS.map((id) => `
      <button type="button" class="sp-seg${d === id ? ' is-on' : ''}" data-diff="${id}" aria-pressed="${d === id}">
        ${diffShapeSVG(tierOf(id))}<span>${esc(t('diff_' + id))}</span><small>${esc(lanes ? t('secs_n', { n: LANES_TUNING[id].roll }) : t(id === 'hard' ? 'diff_hard_sub' : 'balls_n', { n: TUNING[id].balls }))}</small></button>`).join('');
    this._syncSetupBest();
    if (this.screen === 'over' && this._lastOver) this._fillOver(this._lastOver);
  }
  _syncSetupBest() {
    const b = bestFor(this.settings.difficulty, this.settings.table);
    const el = this.root.querySelector('[data-role="setupBest"]');
    el.textContent = b > 0 ? t('best', { n: fmt(b) }) : '';
  }
  _showOnly(name) {
    for (const k of Object.keys(this.ov)) this.ov[k].hidden = k !== name;
    // the touch hints belong to the table only while it is played
    if (name) this.hints.hidden = true;
    this.root.classList.toggle('is-setup', name === 'setup' || (name === 'help' && !this.live));
  }
  _showSetup() {
    this.screen = 'setup';
    this._syncSetupBest();
    this._showOnly('setup');
  }

  // --- layout ----------------------------------------------------------------------------------
  _layout() {
    // The CONTENT box: clientWidth/Height include the stage's padding (the bottom one holds the iPhone's home bar),
    // and the table's frame ring is drawn 5px outside it. Sizing from the padded box made the table ~40px too tall on
    // an iPhone, so it overlapped the scoreboard row (2026-12-17, Matt's screenshot).
    const cs = getComputedStyle(this.stage);
    const px = (v) => parseFloat(v) || 0;
    const RING = 6;
    const sw = this.stage.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight) - RING * 2;
    const sh = this.stage.clientHeight - px(cs.paddingTop) - px(cs.paddingBottom) - RING * 2;
    if (!(sw > 0) || !(sh > 0)) { requestAnimationFrame(() => { if (instance === this) this._layout(); }); return; }
    const dpr = window.devicePixelRatio || 1;
    const s = Math.min(sw / W, sh / H);
    const w = Math.floor(W * s), h = Math.floor(H * s);
    this.tableEl.style.width = w + 'px';
    this.tableEl.style.height = h + 'px';
    this.renderer.resize(w, h, dpr);
    this._tableScale = s;
    const bw = this.dmdBox.clientWidth, bh = this.dmdBox.clientHeight;
    const dw = Math.min(bw, bh * 4), dh = Math.round(dw / 4);
    this.dmd.resize(Math.floor(dw), dh, dpr);
    this._stageSize = sw + 'x' + sh + ':' + bw;
    this._placeHints();
    this._draw(0);
  }
  _placeHints() {
    const s = this._tableScale || 1;
    const P = TABLE.plunger;
    // "Hold to launch" sits beside the ball, just left of the plunger lane (2026-12-21: it floated over the inlane)
    this.hints.style.setProperty('--sp-pr', ((W - 532) * s) + 'px');
    this.hints.style.setProperty('--sp-py', ((P.y - 140) * s) + 'px');
  }

  // --- the game's lifecycle ----------------------------------------------------------------------
  _play() {
    this._releaseAll();
    this.live = true;
    this.recorded = false;
    this.screen = 'game';
    this._showOnly(null);
    this.dmd.reset();
    this._coachReset();
    this._coachOn = this.settings.coached < COACH_GAMES;
    if (this._coachOn) { this.settings.coached++; saveSettings(this.settings); }
    this.game.start(this.settings.difficulty);
    this._runBest = bestFor(this.settings.difficulty, this.settings.table);
    this.hints.hidden = !!this.settings.helped;
    this.hints.classList.remove('is-pull', 'is-flip');
    this._start();
  }
  _pause() {
    if (this.screen !== 'game') return;
    this._releaseAll();
    this._coachReset();
    this.screen = 'paused';
    this._showOnly('pause');
  }
  _resume() {
    this._coverPaused = false;
    if (this.screen !== 'paused') return;
    this.screen = 'game';
    this._showOnly(null);
    this.hints.hidden = !!this.settings.helped || !this.game.ballOnPlunger();
    this.last = performance.now();
    this._start();
  }
  /** Record the game, once. A game that ended always records; one left mid-game only if it scored. */
  _finish(ended) {
    if (!this.live || this.recorded) return false;
    this.recorded = true;
    this.live = false;
    const g = this.game;
    const s = g.summary();
    if (!ended && !(s.score > 0)) return false;
    const d = g.diff;
    const lanes = g.table === 'lanes';
    const before = bestFor(d, lanes ? 'lanes' : 'nebula');
    try {
      // the mode is the table (and the difficulty is withMode's own): every setting that defines the game
      const st = withMode(() => ({ t: lanes ? 'lanes' : 'nebula' }), d,
        () => recordResult(STATS_ID, d, null),
        () => ({
          hi: s.score,
          detail: lanes
            ? () => ({ strikes: s.strikes | 0, spares: s.spares | 0, frames: s.frames.length, loopPins: s.loops | 0, holePins: s.holes | 0 })
            : () => ({ orbits: s.loops, jackpots: s.jackpots, multiball: s.multiballs, ramps: s.ramps | 0, missions: s.missions | 0, comets: s.comets | 0 }),
          log: () => ({ ...g.privateLog, end: ended ? 'over' : 'left' }),
        }));
      if (!st) console.warn('[pinball] result not recorded (rate gate or store refused it)');
    } catch (err) { console.error('[pinball] recording the result failed', err); }
    return s.score > before;
  }
  /** A coaching line: once per game for each moment, one at a time (later ones wait their turn). True = shown. */
  _coach(id, v) {
    if (!this._coachOn || !this.live || this._coachSeen.has(id)) return false;
    const text = t('co_' + id, v);
    if (text === 'co_' + id) return false;
    this._coachSeen.add(id);
    this._coachQ.push(text);
    if (!this._coachT) this._coachNext();
    return true;
  }
  _coachNext() {
    const text = this._coachQ.shift();
    if (!text) { this._coachT = 0; this.coachEl.hidden = true; return; }
    this.coachEl.textContent = text;
    this.coachEl.hidden = false;
    this._coachT = setTimeout(() => this._coachNext(), COACH_MS);
  }
  _coachReset() {
    clearTimeout(this._coachT); this._coachT = 0;
    this._coachQ = []; this._coachSeen = new Set();
    if (this.coachEl) this.coachEl.hidden = true;
  }
  _gameOver(s) {
    this._releaseAll();
    this._coachReset();
    const rec = this._finish(true);
    this._lastOver = { ...s, rec, best: bestFor(s.diff, s.table === 'lanes' ? 'lanes' : 'nebula') };
    this.screen = 'over';
    this._fillOver(this._lastOver);
    this._showOnly('over');
    this.liveEl.textContent = t('say_over', { n: fmt(s.score) });
  }
  _fillOver(o) {
    const q = (r) => this.root.querySelector(`[data-role="${r}"]`);
    q('overScore').textContent = fmt(o.score);
    q('overRecord').hidden = !o.rec;
    q('overRecord').textContent = t('new_best');
    const card = q('overCard');
    card.hidden = o.table !== 'lanes';
    if (o.table === 'lanes') {
      // the scorecard: two rows of five frames, each its marks and its running total, and nothing else
      const fr = o.frames || [];
      const cell = (i) => { const f = fr[i] || { marks: [], total: null };
        return `<span class="sp-fr${i === 9 ? ' sp-fr10' : ''}"><i>${i + 1}</i><b>${esc(f.marks.join(' ')) || '&nbsp;'}</b><em>${f.total == null ? '&nbsp;' : f.total}</em></span>`; };
      card.innerHTML = `<div>${[0, 1, 2, 3, 4].map(cell).join('')}</div><div>${[5, 6, 7, 8, 9].map(cell).join('')}</div>`;
      q('overStats').hidden = true;
      const best = o.best | 0;
      q('overBest').hidden = !!o.rec || !(best > 0);
      q('overBest').textContent = t('best', { n: fmt(best) });
      return;
    }
    // only what the game made, the biggest three (2026-12-21: "0 Missions, 0 Jackpots" every game), and the best score
    const all = [['stat_orbits', o.loops | 0], ['stat_ramps', o.ramps | 0], ['stat_missions', o.missions | 0], ['stat_multiball', o.multiballs | 0], ['stat_jackpots', o.jackpots | 0]];
    const show = all.filter((x) => x[1] > 0).slice(-3);
    q('overStats').hidden = !show.length;
    q('overStats').innerHTML = show.map(([k, v]) => `<span><b>${fmt(v)}</b><small>${esc(t(k))}</small></span>`).join('');
    const best = o.best | 0;
    q('overBest').hidden = !!o.rec || !(best > 0);
    q('overBest').textContent = t('best', { n: fmt(best) });
  }
  _toMenu() {
    this._finish(false);
    this._releaseAll();
    this.game.attract();
    this.dmd.reset();
    this.hints.hidden = true;
    this._showSetup();
    this._start();
  }

  // --- effects -----------------------------------------------------------------------------------
  _fx(type, d) {
    const R = this.renderer, b = d && d.ball, rd = this.reduce;
    const T = this.T;
    const at = (id) => T.bumpers.find((x) => x.id === id);
    if (T.pins && this._fxLanes(type, d, R, b, rd)) return;
    // the feel pass (2026-12-23): big moments shake the table and run a light show; small hits stay small. The
    // shake, strobes, and flashes are off under reduced motion (the renderer and the checks below)
    if (this._fxBig(type, d, R, b, rd)) return;
    if (type === 'bumper') { const bp = at(d.id); if (bp && b) R.burst((bp.x + b.x) / 2, (bp.y + b.y) / 2, 'magenta', 8, 260, rd); }
    else if (type === 'sling' && b) R.burst(b.x, b.y, 'cyan', 6, 200, rd);
    else if (type === 'drop' && b) R.burst(b.x, b.y - 10, 'yellow', 10, 240, rd);
    else if (type === 'orbit') R.pop(150, 610, '+' + fmt(d.v || 0), R.COLORS.cyan, 17);
    else if (type === 'scoop') { const sc = this.T.scoop; R.burst(sc.x, sc.y, 'magenta', 12, 220, rd); }
    else if (type === 'skill') { if (!rd) R.flash('cyan', 0.5); R.burst(300, 128, 'cyan', 20, 320, rd); R.show('strobe', 'cyan', 0.8); }
    else if (type === 'kick') R.burst(this.T.kickback.x, 900, 'green', 14, 300, rd);
    else if (type === 'comet' && b) { R.burst(b.x, b.y - 8, 'white', 18, 320, rd); R.pop(b.x, b.y - 30, '+' + fmt(d.v || 0), R.COLORS.cyan, 16); }
  }

  /** Strike Lanes' moments (2026-12-25): a pin's spark, the strike and the spare (a shake, rings, a light show), the
   *  loop and the hole. True = handled; the rest (bumpers, slings, the nudge, the last chance) are Nebula's. */
  _fxLanes(type, d, R, b, rd) {
    const T = this.T, pin = (id) => T.pins.find((p) => p.id === id), cx = T.pins[0].x, cy = T.pins[3].y + 24;
    switch (type) {
      case 'pin': { const p = pin(d.id); if (p) R.burst(p.x, p.y, d.src === 'k' || d.src === 'c' ? 'white' : 'gold', d.src === 'c' ? 5 : 8, 220, rd); return true; }
      case 'strike': R.shake(6 + 2 * Math.min(3, d.run | 0)); R.show('radial', 'gold', 1.4, cx, cy); R.ring(cx, cy, 'gold', 220, 0.7, 12); R.ring(cx, cy, 'white', 140, 0.5, 8); if (!rd) R.flash('gold', 0.55); R.burst(cx, cy, 'gold', 36, 460, rd); return true;
      case 'spare': R.shake(4); R.show('sweep', 'cyan', 1.1); R.ring(cx, cy, 'cyan', 180, 0.6, 10); if (!rd) R.flash('cyan', 0.4); R.burst(cx, cy, 'cyan', 24, 360, rd); return true;
      case 'loop': R.show('chase', 'cyan', 0.7); return true;
      case 'hole': { const sc = T.scoop; R.ring(sc.x, sc.y, 'gold', 90, 0.45, 8); R.burst(sc.x, sc.y, 'gold', 14, 240, rd); return true; }
      case 'lanes': R.burst(300, 160, 'cyan', 16, 260, rd); R.show('chase', 'amber', 0.7); return true;
      case 'rollLost': return true;
      case 'eject': return true;
      default: return false;
    }
  }
  /** The big moments and the nudge. True = handled. */
  _fxBig(type, d, R, b, rd) {
    const sc = this.T.scoop;
    switch (type) {
      case 'flipHit': if (d.active && d.speed > 500) { R.flipHit(d.id); if (d.speed > 1400) R.burst(d.x, d.y, 'cyan', 4, 160, rd); } return true;
      case 'nudge': R.jolt(Math.max(-1, Math.min(1, d.dx)), d.dy, d.save ? 9 : 7); if (d.save) R.burst(279, 1010, 'cyan', 16, 300, rd); return true;
      case 'warning': R.shake(3); return true;
      case 'tilt': R.shake(10); if (!rd) R.flash('red', 0.5); return true;
      case 'lastChance': if (b) R.ring(b.x, b.y, 'cyan', 90, 0.6, 6); return true;
      case 'lcSave': R.show('radial', 'cyan', 0.7, 279, 1000); R.shake(3); return true;
      case 'jackpot': {
        const x = b ? b.x : 560, y = b ? b.y : 250;
        R.shake(7); R.show('radial', 'gold', 1.3, x, y); R.ring(x, y, 'gold', 170, 0.6, 10);
        if (!rd) R.flash('gold', 0.6);
        R.burst(x, y, 'gold', 30, 420, rd); return true;
      }
      case 'super': R.shake(12); R.show('strobe', 'gold', 1.3); R.ring(sc.x, sc.y, 'white', 240, 0.7, 12); if (!rd) R.flash('white', 0.7); R.burst(sc.x, sc.y, 'gold', 40, 480, rd); return true;
      case 'multiball': R.shake(9); R.show('chase', 'magenta', 2.6); R.ring(sc.x, sc.y, 'magenta', 220, 0.7, 12); if (!rd) R.flash('magenta', 0.7); R.burst(sc.x, sc.y, 'magenta', 30, 420, rd); return true;
      case 'supernova': R.shake(12); R.show('radial', 'amber', 3.2, 279, 600); R.ring(279, 600, 'amber', 420, 1.0, 14); if (!rd) R.flash('amber', 0.9); R.burst(279, 600, 'amber', 40, 520, rd); return true;
      case 'missionDone': R.shake(6); R.show('sweep', 'gold', 1.4); R.ring(279, 572, 'gold', 200, 0.7, 10); if (!rd) R.flash('gold', 0.6); R.burst(279, 572, 'gold', 30, 380, rd); return true;
      case 'mission': R.show('sweep', 'gold', 0.9); if (!rd) R.flash('gold', 0.35); return true;
      case 'lock': R.show('chase', 'magenta', 0.9); R.ring(sc.x, sc.y, 'magenta', 110, 0.5, 8); R.burst(sc.x, sc.y, 'magenta', 16, 260, rd); return true;
      case 'extraBall': R.shake(5); R.show('strobe', 'red', 1.0); R.ring(sc.x, sc.y, 'red', 150, 0.6, 10); return true;
      case 'ramp': {
        const c = d.combo | 0;
        if (b) { R.burst(b.x, b.y, 'cyan', 14 + 4 * c, 260 + 30 * c, rd); if (c >= 2) R.ring(b.x, b.y, 'cyan', 80 + 30 * c, 0.5, 8); }
        R.pop(140, 720, '+' + fmt(d.v || 0), R.COLORS.cyan, 17);
        if (c >= 2) { R.shake(2 + c); R.show('sweep', 'cyan', 0.8); }
        return true;
      }
      case 'lanes': R.burst(300, 160, 'cyan', 16, 260, rd); R.show('chase', 'amber', 0.7); return true;
      default: return false;
    }
  }

  // --- input -------------------------------------------------------------------------------------
  _click(e) {
    const tseg = e.target.closest('[data-table]');
    if (tseg) {
      if (tseg.dataset.table === this.settings.table || !TABLES.includes(tseg.dataset.table)) return;
      this.settings.table = tseg.dataset.table;
      saveSettings(this.settings);
      this._makeGame();
      this.game.attract();
      this.dmd.reset();
      this._relabel();
      this._draw(0);
      return;
    }
    const seg = e.target.closest('[data-diff]');
    if (seg) {
      this.settings.difficulty = seg.dataset.diff;
      saveSettings(this.settings);
      this.root.querySelectorAll('[data-diff]').forEach((x) => { x.classList.toggle('is-on', x === seg); x.setAttribute('aria-pressed', String(x === seg)); });
      this._syncSetupBest();
      if (this.settings.table === 'lanes') this._relabel();   // How to play names the roll's seconds
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'play' || act === 'again') this._play();
    else if (act === 'howto') { this.screen = 'help'; this._showOnly('help'); }
    else if (act === 'helpClose') this._showSetup();
    else if (act === 'pause') { if (this.screen === 'game') this._pause(); else if (this.screen === 'paused') this._resume(); }
    else if (act === 'resume') this._resume();
    else if (act === 'quit' || act === 'menu') this._toMenu();
  }
  /** Which control a touch at clientX is: the plunger takes the right half while the ball waits. */
  _zone(clientX) {
    const r = this.root.getBoundingClientRect();
    const right = clientX >= r.left + r.width / 2;
    // ONE finger works the plunger; a second finger on the right half is the right flipper (2026-12-21: a second
    // finger used to join the plunger, and lifting one left it pulled with the ball never launched)
    const plungerHeld = [...this.pointers.values()].includes('P') || this.keys.P;
    if (right && !plungerHeld && this.game.ballOnPlunger() && this.game.world.balls.length === 1) return 'P';
    return right ? 'R' : 'L';
  }
  _press(zone, on) {
    if (zone === 'P') {
      this.game.plunge(on);
      if (on) this.hints.classList.add('is-pull');
      if (!on && !this.settings.helped) {
        // the first launch ever: the hint turns into "Flip" on both sides for a moment
        this.settings.helped = true; saveSettings(this.settings);
        this.hints.classList.add('is-flip');
        clearTimeout(this._hintT);
        this._hintT = setTimeout(() => { this.hints.hidden = true; this.hints.classList.remove('is-flip'); }, 2600);
      } else if (!on && !this.hints.classList.contains('is-flip')) this.hints.hidden = true;
    } else this.game.flip(zone, on);
  }
  _pointerDown(e) {
    if (this.screen !== 'game') return;
    if (e.target.closest && e.target.closest('button, .sp-card')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const zone = this._zone(e.clientX);
    this.pointers.set(e.pointerId, zone);
    this.swipes.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp || performance.now(), done: zone === 'P' });
    try { this.root.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    this._press(zone, true);
  }
  /** The nudge (2026-12-23): a finger that moves up quickly (40 px or so within a quarter second of touching down)
   *  bumps the table, once per touch. The touch down already flipped, as before: a swipe flips AND nudges. */
  _pointerMove(e) {
    const s = this.swipes.get(e.pointerId);
    if (!s || s.done || this.screen !== 'game') return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y, el = (e.timeStamp || performance.now()) - s.t;
    if (el > 260) { s.done = true; return; }
    const need = Math.max(28, this.root.clientHeight * 0.045);
    if (-dy >= need && -dy > Math.abs(dx) * 0.8) { s.done = true; this.game.nudge(dx, dy); }
  }
  _pointerUp(e) {
    this.swipes.delete(e.pointerId);
    const zone = this.pointers.get(e.pointerId);
    if (!zone) return;
    this.pointers.delete(e.pointerId);
    // another finger may still hold the same flipper (the plunger always lets go with its own finger)
    if (zone !== 'P' && ([...this.pointers.values()].includes(zone) || this.keys[zone])) return;
    this._press(zone, false);
  }
  _releaseAll() {
    for (const z of new Set(this.pointers.values())) this._press(z, false);
    this.pointers.clear();
    this.swipes.clear();
    for (const k of ['L', 'R']) { if (this.keys[k]) { this.keys[k] = false; this.game.flip(k, false); } }
    if (this.keys.P) { this.keys.P = false; this.game.plunge(false); }
  }
  _keyOf(e) {
    const k = e.key, c = e.code;
    if (k === 'ArrowLeft' || k === 'z' || k === 'Z' || c === 'ShiftLeft') return 'L';
    if (k === 'ArrowRight' || k === 'm' || k === 'M' || k === '/' || c === 'ShiftRight') return 'R';
    if (k === ' ' || k === 'Spacebar' || k === 'ArrowDown' || k === 'Enter') return 'P';
    if (k === 'ArrowUp' || k === 'n' || k === 'N') return 'N';
    return null;
  }
  _keyDown(e) {
    if (e.key === 'p' || e.key === 'P' || e.key === 'Escape') {
      if (this.screen === 'game') this._pause(); else if (this.screen === 'paused') this._resume();
      return;
    }
    if (this.screen !== 'game') return;
    const z = this._keyOf(e);
    if (!z) return;
    e.preventDefault();
    if (e.repeat || this.keys[z]) return;
    if (z === 'N') { this.game.nudge(0, -1); return; }   // Up or N: a nudge straight up (2026-12-23)
    this.keys[z] = true;
    this._press(z, true);
  }
  _keyUp(e) {
    const z = this._keyOf(e);
    if (!z || !this.keys[z]) return;
    this.keys[z] = false;
    if (z !== 'P' && [...this.pointers.values()].includes(z)) return;
    this._press(z, false);
  }

  // --- clock -------------------------------------------------------------------------------------
  _start() {
    if (this.raf || document.hidden) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame((n) => this._frame(n));
  }
  _stop() { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; }
  _frame(now) {
    this.raf = 0;
    if (instance !== this) return;
    let dt = Math.max(0, (now - this.last) / 1000); this.last = now;
    if (dt > 0.05) dt = 0.05;
    // a plunger pulled with no finger or key on it any more (a lost pointerup) launches
    if (this.game.pulling && !this.keys.P && ![...this.pointers.values()].includes('P')) this.game.plunge(false);
    const paused = this.screen === 'paused' || this.screen === 'over';
    if (!paused) this.game.update(dt);
    this._draw(paused ? 0 : dt);
    if (this.screen === 'paused') return;
    this.raf = requestAnimationFrame((n) => this._frame(n));
  }
  _draw(dt) {
    const g = this.game;
    g.waitPlunge = g.ballOnPlunger() && !g.pulling && !g.demo;
    this.renderer.frame(g, g.time, dt);
    this.dmd.update(dt, g, tr, bestFor(this.settings.difficulty, this.settings.table));
  }

  destroy() {
    clearTimeout(this._hintT);
    clearTimeout(this._coachT);
    this._finish(false);
    this._stop();
    document.removeEventListener('keydown', this._onKey);
    document.removeEventListener('keyup', this._onKeyUp);
    document.removeEventListener('visibilitychange', this._onVis);
    window.removeEventListener('blur', this._onBlur);
    if (this.reduceMQ.removeEventListener) this.reduceMQ.removeEventListener('change', this._onReduce);
    if (this._offResize) this._offResize();
    if (this._ro) this._ro.disconnect();
    if (this._offLang) this._offLang();
    this.host.innerHTML = '';
  }
}

export function init(container) {
  if (instance) destroy();
  instance = new PinballUI(container);
  // test tools only (localhost; the live site has no seam: js/seams.js)
  exposeSeam('__spTest', { ui: () => instance, game: () => instance && instance.game });
}
export function destroy() {
  if (!instance) return;
  const i = instance;
  instance = null;
  i.destroy();
}
/** Literal meaning: a live game (playing or paused) would be lost by leaving. */
export function isInProgress() {
  return !!(instance && instance.live && (instance.screen === 'game' || instance.screen === 'paused'));
}
/** The hub covers the game (Leave? dialog, a sideways phone): pause, as when the app is hidden. */
export function onCovered() { try { if (instance && instance.screen === 'game') { instance._pause(); instance._coverPaused = true; } } catch (err) { console.warn('[pinball] pause', err); } }
/** "Keep playing" on the hub's Leave? dialog: carry on where the cover paused it (2026-12-21, a tester stayed paused). */
export function onUncovered() { try { if (instance && instance._coverPaused && instance.screen === 'paused') instance._resume(); if (instance) instance._coverPaused = false; } catch (err) { console.warn('[pinball] resume', err); } }
export default { init, destroy, isInProgress, onCovered, onUncovered };

// battle-arena/js/ui.js - BATTLE ARENA: home, draft, the battle, the module contract.
// The rules live in engine.js (pure, JSON state, seeded RNG); this file only draws them and turns
// the engine's `events` into animation. The computer is cpu.js; the pictures are art.js.
//
// THE LAW applies here. `gamehub.battlearena.v1` holds preferences only (difficulty, last team,
// who opens next, which tips were seen). `gamehub.battlearena.save.v1` holds the match in
// progress (the engine state, written after every move) so leaving is lossless. A finished match
// vs the computer goes to the shared recorder, `recordResult('battlearena', diff, won)`, exactly
// once, and only then is the save removed. Unlocks are DERIVED from total wins at read time;
// nothing here stores an unlock.
import { exposeSeam } from '../../js/seams.js';
import { onViewportResize } from '../../js/viewport.js';
import { backStack } from '../../js/back-stack.js';
import { makeT, myName } from '../../js/i18n.js';
import { recordResult, loadStats, withMode, logPlayData } from '../../js/game-stats.js';
import { loadProfile } from '../../js/profile-store.js';
import { diffShapeSVG, tierOf } from '../../js/difficulty-tiers.js';
import { STRINGS } from './strings.js';
import * as E from './engine.js';
import { chooseMove, chooseTeam, chooseOne, HARD_BUDGET_MS } from './cpu.js';
import { MONSTERS, BY_ID, unlockedIds, specialOf, costOf, RULES_VERSION, NEXT_RULES, ELEMENT_COLOR, ELEMENTS, monName, BERRIES_TO_EVOLVE } from './monsters.js';
import { monsterSVG, gemSVG, elementBadge, arenaSVG, lobbyBG } from './art.js';
import { mirror, mirrorEvents, entryOf, moveOf, teamMode, onlineMode, matchDetail } from './online.js';
/** A match vs the computer: the player's drafted team (side 0) and who opened. */
const modeOf = (s) => ({ ...teamMode(s, 0), first: s && s.first === 1 ? 'them' : 'me', ...(s && s.rv >= 6 ? { rules: 'v' + s.rv } : {}) });
/** The redesigned rules (v6, then v7) in matches vs the computer: admin devices from 2026-12-03, everyone from 2026-12-28 (Matt:
 *  "release ... Battle Arena rules v6"). ONLINE matches stay on RULES_VERSION: online.js has no entry for an aim, a bomb pick or
 *  a shop buy yet. Plan: game-hub-server docs/BATTLE-ARENA-REDESIGN-2026-12-03.md. */
/** Display fixes from the 2026-12-15 test play, ADMIN DEVICES ONLY until Matt says "release it" (screen only: no rule, move,
 *  record or save changes). On every other phone the screen is exactly what it was. */
let ADM_MOUNT = null;   // read ONCE per mount (the hub can re-check admins/ mid-session; the .ba-adm class and these must agree)
// RELEASED to everyone 2026-12-16 (Matt: "Make all live for everyone"): the 2026-12-15 fixes were admin devices only until then.
const admFix = () => true;
import { playAttack, evolveScene } from './attacks.js';
import { noteTipShown, noteTipDone } from '../../js/tips-log.js';

const t = makeT(STRINGS);
const CSS_MARK = 'data-battlearena-css';
const SETTINGS_KEY = 'gamehub.battlearena.v1';
const SAVE_KEY = 'gamehub.battlearena.save.v1';
const DIFFS = ['easy', 'medium', 'hard'];
const ME = 0, CPU = 1;
/** A team never has two monsters of one element (2026-11-14): the first of each element, in order. */
const oneOfEach = (ids) => ids.filter((id, i) => BY_ID[id] && !ids.slice(0, i).some((x) => BY_ID[x] && BY_ID[x].el === BY_ID[id].el));            // SCREEN sides: this phone's player right, the other team left


// Timings, from the reference recordings (slower and weightier than a puzzle game).
const SWAP_MS = 190;
const GLOW_MS = 170;
const POP_MS = 230;
const FALL_BASE_MS = 150;
const FALL_ROW_MS = 60;
const SPECIAL_MS = 1250;
const TURN_BANNER_MS = 1150;
const CPU_THINK_MS = 650;
const CPU_SHOW_MS = 450;
const TURN_SECONDS = 25;          // per MOVE (the reference resets it after every move); live rooms only
const REMOTE_SHOW_MS = 450;       // the other person's swap: the two tiles light up, as the computer's do
const MOVE_HEXES = 2;
// TEST MODE (2026-10-28, Matt: real players he tests with must know "it's in test mode. That must be
// obvious and always clearly present"): a TEST tag on every screen of this game (CSS `.ba-root.is-test
// ::after`). Released 2026-11-23 (Matt: "release it"): off, its CSS removed; the flag stays so a future test can turn it on.
const TEST_MODE = false;

let instance = null;

const readJSON = (key) => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } };
const writeJSON = (key, v) => {
  try { localStorage.setItem(key, JSON.stringify(v)); return true; } catch (err) { console.error('[battle-arena] write failed', key, err); return false; }
};

function readSettings() {
  const raw = readJSON(SETTINGS_KEY) || {};
  return {
    diff: DIFFS.includes(raw.diff) ? raw.diff : 'easy',
    team: Array.isArray(raw.team) ? raw.team.filter((id) => BY_ID[id]).slice(0, 2) : [],
    // Turn-based games alternate who opens (docs/BUILDING-A-GAME.md, setup defaults).
    nextFirst: raw.nextFirst === 1 ? 1 : 0,
    tips: raw.tips && typeof raw.tips === 'object' ? raw.tips : {},      // the first tutorial's seen-list (2026-11-15), kept
    tips2: raw.tips2 && typeof raw.tips2 === 'object' ? raw.tips2 : {},   // the tutorial as rebuilt 2026-11-16 (Matt's 10 shots): its own list, so it plays again
  };
}

/** A match in progress, or null. Anything malformed reads as "no match" (never a crash). */
function readSave() {
  const s = readJSON(SAVE_KEY);
  if (!s || s.v !== 1 || !s.state || !Array.isArray(s.state.board) || s.state.board.length !== E.N) return null;
  if (!Array.isArray(s.state.sides) || s.state.sides.length !== 2) return null;
  if (s.state.sides.some((sd) => !Array.isArray(sd.mons) || sd.mons.some((m) => !BY_ID[m.id]))) return null;
  // `pm`: quitting is now a loss. Since the second pass (2026-10-29) every saved match counts: the board
  // is dealt and shown at once (it was after the player's first move, `pm` false before that).
  return { v: 1, diff: DIFFS.includes(s.diff) ? s.diff : 'easy', state: s.state, pm: true,
    bs: s.bs && typeof s.bs === 'object' ? s.bs : null, bj: s.bj && typeof s.bj === 'object' && Array.isArray(s.bj.mv) ? s.bj : null };   // private play data (2026-11-23)
}

/** Is a match handed over to this game's next mount (alert.js armOpen / armChallenge)? */
function hasArmedOpen() { try { return !!sessionStorage.getItem('gamehub.battlearena.open.v1'); } catch { return false; } }
/** Was this phone in a live room when the game last closed (live.js ROOM_KEY)? */
function hasLiveRoom() { try { return !!localStorage.getItem('gamehub.battlearena.room.v1'); } catch { return false; } }

/** "3 more wins" (one win: "1 more win"). */
const winsMore = (n) => (n === 1 ? t('winsMore1') : t('winsMore', { n }));

/** Total Battle Arena wins on this device's store: the ONLY input to unlocks. */
function totalWins() {
  try { return ((loadStats().games.battlearena || {}).total || {}).won | 0; } catch { return 0; }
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
  const href = new URL('../css/battle-arena.css', import.meta.url).href;
  if (document.head.querySelector('[' + CSS_MARK + ']')
    || [...document.head.querySelectorAll('link[rel="stylesheet"]')].some((l) => l.href === href)) {
    return Promise.resolve();
  }
  return new Promise((res) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.setAttribute(CSS_MARK, '1');
    link.onload = link.onerror = () => res();       // a 404 must not hang the mount for ever
    document.head.appendChild(link);
    setTimeout(res, 2500);
  });
}

const escapeHTML = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reducedMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

const ICONS = {
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2.5" fill="currentColor"/><path d="M8 10V7a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>',
  heart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-8-5.2-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.8-8 11-8 11z" fill="#E0532F"/></svg>',
  shield: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l8 3v6c0 5-3.4 9-8 11-4.6-2-8-6-8-11V5z" fill="#9fb3c8" stroke="#2c3b4d" stroke-width="1.8"/></svg>',
  snow: '<svg viewBox="0 0 24 24" aria-hidden="true"><g stroke="#bfe6ff" stroke-width="2.2" stroke-linecap="round"><path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7"/></g></svg>',
  hex: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l8.7 5v10L12 22l-8.7-5V7z" fill="#7B4FC4" stroke="#C9A2F0" stroke-width="1.6"/><circle cx="12" cy="12" r="3" fill="#C9A2F0"/></svg>',
  berry: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="8" fill="currentColor"/><path d="M12 5c0-3 2-4 5-4-1 3-2 4-5 4z" fill="#2E9E44"/></svg>',
  menu: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
  online: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="8" r="3.4" fill="currentColor"/><circle cx="16.5" cy="9" r="2.8" fill="currentColor" opacity=".7"/><path d="M2 20c0-3.6 2.7-6 6-6s6 2.4 6 6z" fill="currentColor"/><path d="M14.6 14.4c.6-.2 1.2-.3 1.9-.3 3 0 5.5 2.2 5.5 5.9h-6.4" fill="currentColor" opacity=".7"/></svg>',
  paw: '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor"><ellipse cx="12" cy="16.5" rx="5.6" ry="4.6"/><ellipse cx="5" cy="10.5" rx="2.2" ry="2.8"/><ellipse cx="9.2" cy="5.8" rx="2.2" ry="2.9"/><ellipse cx="14.8" cy="5.8" rx="2.2" ry="2.9"/><ellipse cx="19" cy="10.5" rx="2.2" ry="2.8"/></g></svg>',
  flag: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 21V3" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><path d="M7 4h11l-3 4 3 4H7z" fill="currentColor"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h12M12 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

/** One line per special effect, for the monster card. */
function effectLines(sp, rv = 1) {
  const to7 = rv >= 6 && admFix();   // v6+: Thornpaw turns pieces into its PARTNER's colour, not leaf (admin fix 2026-12-15)
  const out = [];
  if (sp.dmg) out.push(t('fx_dmg', { n: sp.dmg }));
  if (sp.heal) out.push(t('fx_heal', { n: sp.heal }));
  if (sp.shield) out.push(t('fx_shield', { n: sp.shield }));
  if (sp.drain) out.push(t('fx_drain', { n: sp.drain }));
  if (sp.freeze) out.push(t('fx_freeze'));
  if (sp.chill) out.push(t('fx_chill'));
  if (sp.curse) out.push(t('fx_curse', { n: sp.curse.tick, k: sp.curse.turns }));
  if (sp.chain) out.push(t('fx_chain', { n: sp.chain }));
  if (sp.rows) out.push(sp.rows === 1 ? t('fx_rows1') : t('fx_rowsN', { n: sp.rows }));
  if (sp.convert) out.push(t(to7 ? 'fx_convert7' : 'fx_convert', { n: sp.convert }));
  if (sp.col) out.push(sp.col === 1 ? t('fx_col1') : t('fx_colN', { n: sp.col }));
  if (sp.block) out.push(t('fx_block', { n: sp.block }));
  return out;
}

/** One SHORT line per effect, for the Monsters screen's third-width tiles (the card says it in full). */
/** Does this board have a swap that lines up 3+ of one of these monsters' gem colours? (The tutorial's first board.) */
function ownLine(state, team) {
  const els = team.map((id) => (BY_ID[id] || {}).el).filter(Boolean);
  const kinds = els.includes('all') ? ELEMENTS : els;
  for (const mv of E.legalMoves(state)) {
    const b = state.board.slice(); const t = b[mv.a]; b[mv.a] = b[mv.b]; b[mv.b] = t;
    if (E.findRuns(b).some((r) => kinds.includes(r.k) && (r.cells.includes(mv.a) || r.cells.includes(mv.b)))) return true;
  }
  return false;
}

function tileLines(sp, rv = 1) {
  const to7 = rv >= 6 && admFix();
  const out = [];
  if (sp.dmg) out.push(t('tx_dmg', { n: sp.dmg }));
  if (sp.heal) out.push(t('tx_heal', { n: sp.heal }));
  if (sp.shield) out.push(t('tx_shield', { n: sp.shield }));
  if (sp.drain) out.push(t('tx_drain', { n: sp.drain }));
  if (sp.freeze) out.push(t('tx_freeze'));
  if (sp.chill) out.push(t('tx_chill'));
  if (sp.curse) out.push(t('tx_curse', { n: sp.curse.tick, k: sp.curse.turns }));
  if (sp.chain) out.push(t('tx_chain', { n: sp.chain }));
  if (sp.rows) out.push(sp.rows === 1 ? t('tx_rows') : t('tx_rowsN', { n: sp.rows }));
  if (sp.convert) out.push(t(to7 ? 'tx_convert7' : 'tx_convert', { n: sp.convert }));
  if (sp.col) out.push(sp.col === 1 ? t('tx_col') : t('tx_colN', { n: sp.col }));
  if (sp.block) out.push(t('tx_block', { n: sp.block }));
  return out;
}

/** How to play > Powers: every word a monster's power uses, defined (strings `pw_*` = the word, `pw_*_d` = what it does). */
const POWER_KEYS = ['pw_dmg', 'pw_heal', 'pw_shield', 'pw_drain', 'pw_freeze', 'pw_curse', 'pw_chain', 'pw_rows', 'pw_col', 'pw_block', 'pw_convert', 'pw_all'];
/** The powers list of rules `rv`: from v6 Chill for Freeze, plus Aim. */
const powerKeys = (rv) => (rv >= 6 ? POWER_KEYS.map((k) => (k === 'pw_freeze' ? 'pw_chill' : k)).concat('pw_aim') : POWER_KEYS);

/** How to play's pictures (2026-11-13, Matt: "try to use images"): one small scene per rule, drawn from the
 *  game's own gems and monsters, 132x56. The words beside each are a caption, not the explanation. */
const inner = (svg) => svg.replace(/^<svg[^>]*>|<\/svg>$/g, '');
const helpGem = (k, x, y, s = 26, n) => `<svg x="${x}" y="${y}" width="${s}" height="${s}" viewBox="0 0 40 40">${inner(gemSVG(k, n))}</svg>`;
const helpMon = (x, y, s, evo) => `<svg x="${x}" y="${y}" width="${s}" height="${s}" viewBox="0 0 120 120">${inner(monsterSVG('emberkit', evo))}</svg>`;
const helpArrow = (x, y) => `<path d="M${x} ${y}h16" class="ba-help-arrow"/><path d="M${x + 12} ${y - 5}l6 5-6 5" class="ba-help-arrow"/>`;
const helpBurst = (cx, cy, r) => {
  const pts = [];
  for (let i = 0; i < 16; i++) { const a = (i * Math.PI) / 8, k = i % 2 ? r * 0.5 : r; pts.push(`${(cx + k * Math.cos(a)).toFixed(1)},${(cy + k * Math.sin(a)).toFixed(1)}`); }
  return `<polygon points="${pts.join(' ')}" fill="#F2B705" stroke="#E0532F" stroke-width="2" stroke-linejoin="round"/>`;
};
const HELP_PICS = {
  // a swap lines up three fire gems, and the fire monster charges: the original picture, its white line a proper two-headed
  // curved arrow (solid heads that follow the curve, SVG markers) in a small gap left of the water gem and the fire under it,
  // clear of the first gem (2026-11-15, Matt: "these arrows are terrible").
  helpMatch: () => `<defs><marker id="ba-swap-head" viewBox="0 0 10 10" refX="7" refY="5" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
      <path d="M0 0 L10 5 L0 10 z" fill="#f4efe6"/></marker></defs>
    ${helpGem('fire', 0, 6, 26)}${helpGem('water', 32, 6, 26)}${helpGem('fire', 64, 6, 26)}${helpGem('fire', 32, 36, 26)}
    <path d="M31 23 C 20 27, 20 47, 31 51" fill="none" stroke="#f4efe6" stroke-width="2.4" stroke-linecap="round" marker-start="url(#ba-swap-head)" marker-end="url(#ba-swap-head)"/>
    ${helpArrow(96, 32)}${helpMon(112, 3, 56)}`,
  // a full bar sets off the special: the battle's own energy bar (its gem, a full track, "7/7"), lit as a full bar is
  helpFull: () => `<rect x="14" y="22" width="64" height="20" rx="10" fill="#E0532F" stroke="#ffce3a" stroke-width="3"/>
    <text x="50" y="37" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-weight="900" font-size="14" fill="#fff" stroke="#000" stroke-width="3" paint-order="stroke">7/7</text>
    ${helpGem('fire', 0, 16, 32)}${helpArrow(84, 32)}${helpBurst(134, 32, 28)}${helpMon(108, 4, 54)}`,
  // four berries, then the evolved monster
  helpBerry: () => `${helpGem('berry', 4, 4)}${helpGem('berry', 34, 4)}${helpGem('berry', 4, 34)}${helpGem('berry', 34, 34)}
    ${helpArrow(70, 32)}${helpMon(94, 0, 64, true)}`,
  // a match next to a bomb sets it off
  helpBomb: (n = 5) => `${helpGem('fire', 0, 18, 28)}${helpGem('fire', 30, 18, 28)}${helpGem('fire', 60, 18, 28)}
    ${helpBurst(110, 32, 30)}${helpGem('bomb', 92, 14, 36, n)}`,
};

/** Rules v7's How to play rows (admin devices): every rule the playtest said was missing, one picture each. */
const hexPic = (x, on = true) => `<path d="M${x + 12} 18 l12 7v14l-12 7-12-7V25z" fill="${on ? '#3fa0ff' : 'none'}" stroke="#bfe3ff" stroke-width="2.2"/>`;
const barPic = (x, txt, k = 'fire') => `<rect x="${x + 14}" y="22" width="78" height="20" rx="10" fill="${ELEMENT_COLOR[k]}" stroke="#ffce3a" stroke-width="3"/>
    <text x="${x + 55}" y="37" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-weight="900" font-size="14" fill="#fff" stroke="#000" stroke-width="3" paint-order="stroke">${txt}</text>${helpGem(k, x, 16, 32)}`;
const plusPic = (x, y, txt) => `<text x="${x}" y="${y}" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-weight="900" font-size="20" fill="#ffce3a" stroke="#000" stroke-width="3" paint-order="stroke">${txt}</text>`;
const HELP7_PICS = {
  help7Moves: () => `${hexPic(4)}${hexPic(32)}${plusPic(78, 40, '+')}${hexPic(90)}${helpGem('spark', 124, 18, 28)}`,
  help7Carry: () => barPic(4, '7/7 +3', 'water'),
  help7Off: () => `${helpGem('shadow', 0, 18, 28)}${helpGem('shadow', 30, 18, 28)}${helpGem('shadow', 60, 18, 28)}${helpArrow(94, 32)}${plusPic(138, 40, '+1')}`,
  help7Aim: () => `<rect x="8" y="6" width="70" height="52" rx="8" fill="rgba(255,255,255,.08)" stroke="#bfe3ff" stroke-width="2"/>
    <path d="M43 6v52M8 32h70" stroke="#bfe3ff" stroke-width="2" stroke-dasharray="4 4"/>
    <rect x="44" y="33" width="33" height="24" rx="5" fill="rgba(255,206,58,.35)" stroke="#ffce3a" stroke-width="2.5"/>
    <circle cx="60" cy="45" r="7" fill="none" stroke="#fff" stroke-width="2.2"/>${helpArrow(90, 32)}${helpMon(112, 3, 56)}`,
  help7Bomb: () => `${helpGem('bomb', 0, 14, 36)}${helpArrow(42, 32)}${helpMon(62, 6, 50)}<text x="118" y="38" font-family="system-ui" font-weight="900" font-size="15" fill="#fff">/</text>${helpGem('berry', 128, 18, 28)}`,
  help7Shop: () => `${helpGem('berry', 0, 18, 28)}${helpGem('berry', 26, 18, 28)}${helpArrow(60, 32)}<svg x="84" y="14" width="34" height="34" viewBox="0 0 24 24">${inner(ICONS.shield)}</svg><svg x="122" y="14" width="34" height="34" viewBox="0 0 24 24">${inner(ICONS.heart)}</svg>`,
};

/** The stage card's second picture: a bomb at 0 hits the mover for 10 (2026-11-14). */
const STAGE_ZERO = () => `${helpGem('bomb', 6, 12, 40, 0)}${helpArrow(56, 32)}${helpBurst(112, 32, 28)}
  <text x="112" y="38" text-anchor="middle" font-family="system-ui,-apple-system,sans-serif" font-weight="900" font-size="17" fill="#fff" stroke="#000" stroke-width="3" paint-order="stroke">\u221210</text>`;

/** Shrink a single-line label until it fits its box, never under 15px (the text floor, root CLAUDE.md;
 *  2026-11-13: it went down to 11px). A label still too long is cut by its own CSS. */
function fitText(el, max = 15) {
  if (!el) return;
  let size = max;
  el.style.fontSize = size + 'px';
  while (size > 15 && el.scrollWidth > el.clientWidth + 0.5) {
    size -= 0.5;
    el.style.fontSize = size + 'px';
  }
}

/** What counts as a back step's popup (the bomb-pieces card on admin devices is not one: `.ba-pot-ov`). */
const POPUPS = '.gh-overlay:not(.ba-pot-ov), .ba-result-ov';

/** Whether this player had a match going at the last look (this page's life only), so the first paint opens on the tab it settles on. */
let ACTIVE_HINT = false;

class BattleArena {
  constructor(root) {
    this.root = root;
    this.settings = readSettings();
    this.disposed = false;
    this.gen = 0;              // bumped on every screen change: a stale animation chain stops
    this.screen = null;
    this.state = null;
    this.diff = 'easy';
    this.names = ['', ''];
    this.busy = false;
    this.sel = null;
    this.tiles = new Map();    // tile id -> element
    this.cell = 48;
    this.ui = null;
    this.offViewport = null;
    this.recorded = false;
    // ONLINE (2026-10-24, online-ui.js): `link` is the challenge or live room this match belongs to
    // (null vs the computer). `canon` is the match in the STORED frame (side 0 = 'a'); `state` is
    // what the screen draws, mirrored when this phone is side 'b' so its player is always on the
    // right (online.js mirror). Vs the computer the two are the same object.
    this.link = null;
    this.canon = null;
    this.inbox = [];
    this._bound = [];
    this._timers = new Set();
    this._screenBound = [];
  }

  // --- listener hygiene: destroy() must leave nothing behind ----------------------------------
  on(target, type, fn, opts) {
    if (!target) return;
    target.addEventListener(type, fn, opts);
    this._bound.push([target, type, fn, opts]);
  }
  unbindAll() {
    for (const [tg, ty, fn, o] of this._bound) { try { tg.removeEventListener(ty, fn, o); } catch {} }
    this._bound = [];
  }
  later(fn, ms) {
    const id = setTimeout(() => { this._timers.delete(id); if (!this.disposed) fn(); }, ms);
    this._timers.add(id);
    return id;
  }
  clearTimers() {
    for (const id of this._timers) clearTimeout(id);
    this._timers.clear();
    for (const id of this._intervals || []) clearInterval(id);
    if (this._intervals) this._intervals.clear();
  }
  /** A pause inside an animation chain. Resolves (never hangs) even after a screen change; the
   *  chain checks its generation after every await. */
  sleep(ms) {
    return new Promise((res) => {
      const id = setTimeout(() => { this._timers.delete(id); res(); }, Math.max(0, ms));
      this._timers.add(id);
    });
  }
  newScreen(name) {
    this.gen++;
    this.clearTimers();
    this.unbindAll();
    if (this.offViewport) { try { this.offViewport(); } catch {} this.offViewport = null; }
    this.screen = name;
    this.busy = false;
    this.sel = null;
    this.tiles = new Map();
    this._tip = null;          // its layer went with the old screen
    this._sawExtra = false;
    this._myMoves = 0;
    this._myTurns = 0;         // the player's turns this screen (the tutorial's later steps wait for the 2nd)
    this._prevTurn = null;
    this._guidedOn = null;     // the turn a guided step last showed (one a turn)
    this._sawPower = null;     // the player's monster whose power went off first
    this._sawBoom = false;     // the player's own match set a bomb off
    this._playingMine = false;
    return this.gen;
  }

  async mount() {
    await ensureCSS();
    if (this.disposed) return;
    this.root.classList.add('ba-root');
    ADM_MOUNT = null;
    ADM_MOUNT = admFix();
    if (ADM_MOUNT) this.root.classList.add('ba-adm');   // admin-only display fixes (2026-12-15), CSS under .ba-root.ba-adm
    if (TEST_MODE) { this.root.classList.add('is-test'); this.root.dataset.test = t('test'); }
    // Read-only hook for headless drivers (Cup Pong's `__cpTest` precedent). Never read by the game.
    exposeSeam('__baTest', this);
    this.armBack();
    // ONLINE FIRST: a match handed over by the launcher / Multiplayer screen / a notification
    // (alert.js armOpen, armChallenge), or a live room this phone was in when it left. Both are
    // looked up synchronously so a vs-computer player downloads none of the online code.
    if (hasArmedOpen() || hasLiveRoom()) {
      const done = await this.openOnline({ armed: true });
      if (done || this.disposed) return;
    }
    const save = readSave();
    // A save is always resumed, even one whose last move WON: the match was saved before its
    // animation, so leaving during it means finish() never ran; resuming records it now (once).
    if (save) this.resume(save);
    else this.renderHome();
  }

  // --- the back step (2026-11-13, Matt: "make sure it has the swipe to go back feature we added to all of the
  // screens in the new leaderboard"). ONE step, four ways in: a left-to-right swipe anywhere on a menu screen (the
  // leaderboard's recognizer, js/leaderboard2-ui.js onTouch*), the phone's own back gesture (js/back-stack.js, one
  // history entry per level), the hub's top-left button (`back()`, reading "‹ Back" while there is a step) and the
  // screen's own back arrow / X (the step CLICKS them, so every way runs the screen's own code). Levels: home and the
  // battle 0; Monsters, the draft and every online screen 1; each open popup +1 (the topmost closes first). In a
  // battle with nothing open the step is the hub's (Leave?), and a swipe there is a move on the board, never a back.
  armBack() {
    this._bs = backStack((n) => { this._backSeq = (this._backSeq | 0) + 1; for (let i = 0; i < n; i++) if (!this.backStep()) break; this.syncBack(); });
    this._obs = new MutationObserver(() => {
      if (this._obsQueued) return;
      this._obsQueued = true;
      queueMicrotask(() => { this._obsQueued = false; this.syncBack(); });
    });
    this._obs.observe(this.root, { childList: true, subtree: true });
    const EDGE = 28, LOCK = 8, FAR = 56, FLICK = 30, SPEED = 0.35;   // the leaderboard's numbers
    this._swStart = (e) => {
      const tt = e.touches && e.touches[0];
      this._sw = null;
      if (!tt || e.touches.length !== 1 || this.backLevel() === 0) return;
      if (this.screen === 'battle' && !this.topPopup()) return;          // the board's swipes are moves
      this._sw = { x: tt.clientX, y: tt.clientY, t: e.timeStamp || 0, dir: '', edge: tt.clientX < EDGE, typing: !!(e.target.closest && e.target.closest('input, textarea')), seq: this._backSeq | 0 };
    };
    this._swMove = (e) => {
      const s = this._sw, tt = e.touches && e.touches[0];
      if (!s || !tt) return;
      if (e.touches.length > 1) { this._sw = null; return; }
      if (!s.dir) {
        const dx = tt.clientX - s.x, dy = tt.clientY - s.y;
        if (Math.hypot(dx, dy) >= LOCK) s.dir = Math.abs(dx) > Math.abs(dy) * 1.5 ? 'h' : 'v';
      }
    };
    this._swEnd = (e) => {
      const s = this._sw;
      this._sw = null;
      if (!s || s.dir !== 'h' || s.edge || s.typing || this.disposed) return;
      if (s.seq !== (this._backSeq | 0)) return;                        // the system's own back swipe already stepped
      const tt = e.changedTouches && e.changedTouches[0];
      if (!tt) return;
      const dx = tt.clientX - s.x, dy = tt.clientY - s.y, dt = Math.max(1, (e.timeStamp || 0) - s.t);
      if (dx < FLICK || Math.abs(dy) > dx * 0.7) return;                // rightward, still mostly sideways
      if (dx < FAR && dx / dt < SPEED) return;                          // a short drag has to be a flick
      this.goBack();
    };
    this.root.addEventListener('touchstart', this._swStart, { passive: true });
    this.root.addEventListener('touchmove', this._swMove, { passive: true });
    this.root.addEventListener('touchend', this._swEnd, { passive: true });
  }
  /** The open popup on top (help, a card, the menu, a "Resign?", the result card...), or null. */
  topPopup() {
    const list = this.root.querySelectorAll(POPUPS);
    return list.length ? list[list.length - 1] : null;
  }
  backLevel() {
    const base = !this.screen || this.screen === 'home' || this.screen === 'battle' ? 0 : 1;
    return base + this.root.querySelectorAll(POPUPS).length;
  }
  /** Keep history and the hub's button in step with what is on screen. */
  syncBack() {
    if (this.disposed || !this._bs) return;
    const lv = this.backLevel();
    this._bs.sync(lv);
    const step = lv > 0;
    if (step !== this._backLabel) {
      this._backLabel = step;
      try { window.dispatchEvent(new CustomEvent('gamehub:backlabel', { detail: step })); } catch { /* old browser */ }
    }
  }
  /** Back through history when it can (so the swipe and the phone's gesture run one code), else straight. */
  goBack() {
    if (this._bs && this._bs.level > 0) this._bs.back();
    else if (this.backStep()) this.syncBack();
  }
  /** ONE step back, by the screen's own controls. False = nothing to step (the hub's back takes over). */
  backStep() {
    const top = this.topPopup();
    if (top) {
      const x = top.querySelector('[data-role="close"], [data-role="no"], [data-role="ok"]');
      if (x) x.click(); else top.remove();
      return true;
    }
    if (!this.screen || this.screen === 'home' || this.screen === 'battle') return false;
    const b = this.root.querySelector('[data-role="back"]');
    if (b) { b.click(); return true; }
    this.renderHome();
    return true;
  }

  /** The online screens (online-ui.js, lazily imported). `armed`: only act on a handed-over match or
   *  a live room to resume; resolves true when it took the screen. */
  async openOnline(opts = {}) {
    let O;
    try { O = await import('./online-ui.js'); } catch (err) { console.error('[battle-arena] online did not load', err); return false; }
    if (this.disposed) return true;
    return O.open(this, opts);
  }

  /** The hub's "same game already open" hand-off (js/hub.js openArmed): a tapped notification or
   *  the Multiplayer screen names a match while this game is up. */
  openArmed() {
    if (this.disposed || (this.link && this.link.kind === 'live')) return;
    this.openOnline({ armed: true });
  }

  // --- home -------------------------------------------------------------------------------------
  /** `tab` ('online' | 'cpu') opens on that tab. Without it: the tab last tapped, else Online when a match is
   *  going and Computer when none is (2026-11-07), decided again once the matches are read. */
  renderHome(tab, note = '') {
    if (tab) this._tab = tab;
    this.newScreen('home');
    const s = this.settings;
    const wins = totalWins();
    const open = unlockedIds(wins);
    // Two of this player's own monsters face off, a new pair each visit.
    const pool = open.slice();
    const pair = [0, 1].map(() => pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    const seg = DIFFS.map((d) => `<button type="button" class="gh-seg__item" data-v="${d}" aria-pressed="${d === s.diff}">${diffShapeSVG(tierOf(d))}<span>${t(d)}</span></button>`).join('');
    const cur = this._tab || (ACTIVE_HINT ? 'online' : 'cpu');
    const words = t('title').split(' ');
    const last = words.pop();
    this.root.innerHTML = `
      ${lobbyBG()}
      <div class="ba-home">
        <div class="ba-home-hero">
          <h1 class="ba-title" aria-label="${t('title')}"><span class="ba-title-a">${words.join(' ')}</span><span class="ba-title-b">${last}</span></h1>
          <div class="ba-home-art" aria-hidden="true">
            <div class="ba-home-mon">${monsterSVG(pair[0])}</div>
            <b class="ba-vs">VS</b>
            <div class="ba-home-mon ba-face-left">${monsterSVG(pair[1])}</div>
          </div>
        </div>
        <div class="ba-home-menu">
          <div class="gh-seg ba-seg ba-tabs" role="group" data-role="tabs">
            <button type="button" class="gh-seg__item" data-tab="online" aria-pressed="${cur === 'online'}"><span>${t('online')}</span><b class="ba-tab-n" hidden></b></button>
            <button type="button" class="gh-seg__item" data-tab="cpu" aria-pressed="${cur === 'cpu'}"><span>${t('tabCpu')}</span></button>
          </div>
          <div class="ba-panel" data-panel="online"${cur === 'online' ? '' : ' hidden'}><div class="ba-onbox"></div></div>
          <div class="ba-panel" data-panel="cpu"${cur === 'cpu' ? '' : ' hidden'}>
            <div class="gh-seg ba-seg" role="group" data-role="diff">${seg}</div>
            <button type="button" class="ba-bigbtn" data-role="play">${t('play')}</button>
          </div>
          <button type="button" class="ba-steelbtn" data-role="dex" aria-label="${t('monsters')} ${open.length}/${MONSTERS.length}">${ICONS.paw}<span>${t('monsters')}</span><span class="ba-count-n">${open.length}/${MONSTERS.length}</span></button>
          <button type="button" class="ba-link" data-role="help">${t('help')}</button>
        </div>
      </div>`;
    fitText(this.root.querySelector('.ba-title-a'), 30);
    fitText(this.root.querySelector('.ba-title-b'), 64);
    for (const b of this.root.querySelectorAll('.ba-steelbtn span:not([class])')) fitText(b, 17);
    const g = this.root.querySelector('[data-role="diff"]');
    this.on(g, 'click', (e) => {
      const b = e.target.closest('.gh-seg__item');
      if (!b) return;
      for (const x of g.querySelectorAll('.gh-seg__item')) x.setAttribute('aria-pressed', String(x === b));
      this.settings.diff = b.dataset.v;
      writeJSON(SETTINGS_KEY, this.settings);          // persist on selection, not only at start
    });
    this.on(this.root.querySelector('[data-role="play"]'), 'click', () => this.renderDraft());
    const tabs = this.root.querySelector('[data-role="tabs"]');
    this.on(tabs, 'click', (e) => {
      const b = e.target.closest('[data-tab]');
      if (!b) return;
      this._tab = b.dataset.tab;
      this.showTab(b.dataset.tab);
    });
    this.on(this.root.querySelector('[data-role="dex"]'), 'click', () => this.renderMonsters());
    this.on(this.root.querySelector('[data-role="help"]'), 'click', () => this.showHelp());
    this.paintOnlineBadge();
    this.fillOnline(note);
    this.fitHome();
  }

  /** NO SCROLLING on a short phone (2026-11-08: on a 360x668 Android the Online tab ran off the bottom and,
   *  on every iPhone, How to play sat on the home bar): the monster art shrinks until the menu fits, down to
   *  64px, then goes; then the spacing tightens; then the logo shrinks (to half at most). Buttons never change. Re-run on every tab switch and resize. */
  fitHome() {
    const home = this.root.querySelector('.ba-home');
    if (!home) return;
    const art = home.querySelector('.ba-home-art');
    const mon = home.querySelector('.ba-home-mon svg');
    home.style.removeProperty('--ba-hm');
    home.style.removeProperty('--ba-lift');
    home.classList.remove('is-tight');
    if (art) art.hidden = false;
    fitText(home.querySelector('.ba-title-a'), 30);
    fitText(home.querySelector('.ba-title-b'), 64);
    const menu = home.querySelector('.ba-home-menu');
    const hero = home.querySelector('.ba-home-hero');
    // The menu (its padding holds the home bar's space) must end on screen, and the hero must hold the logo.
    const over = () => (menu && menu.getBoundingClientRect().bottom > Math.min(window.innerHeight, this.root.getBoundingClientRect().bottom) + 1)
      || (menu && menu.lastElementChild && menu.lastElementChild.getBoundingClientRect().bottom
        > menu.getBoundingClientRect().bottom - parseFloat(getComputedStyle(menu).paddingBottom) + 1)
      || (hero && hero.scrollHeight > hero.clientHeight + 6);   // 2px is the art's own negative margin, not overflow (2026-11-13)
    const lines0 = [...home.querySelectorAll('.ba-title-a, .ba-title-b')];
    if (admFix()) {
      // Admin fix (2026-12-15, UI review): on a short screen the big logo covered the VS monsters, and at 320x568 they were hidden.
      // Here the logo gives way first: smaller under 700px tall, then the monsters to 64px, tighter gaps, the logo down to half,
      // the monsters to 48px, and only then do they go.
      const base0 = lines0.map((el) => parseFloat(el.style.fontSize) || parseFloat(getComputedStyle(el).fontSize));
      const scale = (f) => lines0.forEach((el, i) => { el.style.fontSize = (base0[i] * f).toFixed(1) + 'px'; });
      let f = window.innerHeight < 700 ? 0.8 : 1;
      if (f < 1) scale(f);
      if (!over() || !mon) { this.spreadHome(home, menu, mon); return; }
      let hm = Math.round(mon.getBoundingClientRect().width);
      while (over() && hm > 64) { hm -= 8; home.style.setProperty('--ba-hm', hm + 'px'); }
      if (over()) home.classList.add('is-tight');
      while (over() && f > 0.5) { f -= 0.1; scale(f); }
      while (over() && hm > 48) { hm -= 8; home.style.setProperty('--ba-hm', hm + 'px'); }
      if (over() && art) art.hidden = true;
      return;
    }
    if (!over() || !mon) { this.spreadHome(home, menu, mon); return; }
    let hm = Math.round(mon.getBoundingClientRect().width);
    while (over() && hm > 64) { hm -= 8; home.style.setProperty('--ba-hm', hm + 'px'); }
    if (over() && art) art.hidden = true;
    // Then tighter spacing: the logo up level with the Hub button (it is centred, clear of it), smaller gaps.
    if (over()) home.classList.add('is-tight');
    // Still too tall (a short phone's Online tab): the logo's two lines shrink together, to at most half.
    const lines = [...home.querySelectorAll('.ba-title-a, .ba-title-b')];
    const base = lines.map((el) => parseFloat(el.style.fontSize) || parseFloat(getComputedStyle(el).fontSize));
    for (let f = 0.9; over() && f >= 0.5; f -= 0.1) lines.forEach((el, i) => { el.style.fontSize = (base[i] * f).toFixed(1) + 'px'; });
  }

  /** A TALL phone (2026-11-13, Matt on his iPhone: "everything high up... the content isn't centered"): the room left
   *  under the menu is shared out. The monsters grow first (up to 150px), then everything moves down by half of what is
   *  left, so the space sits evenly above and below. Measured with the TALLER of the two tabs, so the tabs never move. */
  spreadHome(home, menu, mon) {
    if (!menu || !menu.lastElementChild) return;
    const panels = [...menu.querySelectorAll('[data-panel]')];
    const spare = () => {
      const shown = panels.map((p) => p.hidden);
      let least = Infinity;
      for (const p of panels.length ? panels : [null]) {
        if (p) panels.forEach((q) => { q.hidden = q !== p; });
        const end = menu.getBoundingClientRect().bottom - parseFloat(getComputedStyle(menu).paddingBottom);
        least = Math.min(least, end - menu.lastElementChild.getBoundingClientRect().bottom);
      }
      panels.forEach((q, i) => { q.hidden = shown[i]; });
      return least;
    };
    let room = spare();
    if (room < 24) return;
    const art = home.querySelector('.ba-home-art');
    if (mon && art && !art.hidden) {
      const hm = Math.round(mon.getBoundingClientRect().width);
      const grow = Math.min(150 - hm, Math.floor(room * 0.4));
      if (grow > 0) { home.style.setProperty('--ba-hm', (hm + grow) + 'px'); room = spare(); }
    }
    if (room > 16) home.style.setProperty('--ba-lift', Math.floor(room / 2) + 'px');
  }

  /** Show one home tab's panel (no re-render: the Online list and the chosen level stay as they are). */
  showTab(k) {
    for (const b of this.root.querySelectorAll('[data-tab]')) b.setAttribute('aria-pressed', String(b.dataset.tab === k));
    for (const p of this.root.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== k;
    this.fitHome();
  }

  /** The Online tab (online-ui.js fillOnline), then the default tab. */
  async fillOnline(note) {
    const gen = this.gen;
    const box = this.root.querySelector('.ba-onbox');
    if (!box) return;
    let O;
    try { O = await import('./online-ui.js'); } catch (err) {
      // Not loaded (offline on a first visit): say so, with a retry, instead of a "…" forever (2026-11-13).
      console.error('[battle-arena] online did not load', err);
      if (this.disposed || gen !== this.gen) return;
      box.innerHTML = `<p class="ba-ol-note">${escapeHTML(t('e_offline'))}</p><button type="button" class="ba-steelbtn" data-role="ol-retry"><span>${escapeHTML(t('retry'))}</span></button>`;
      this.on(box.querySelector('[data-role="ol-retry"]'), 'click', () => this.fillOnline(note));
      if (!this._tab) this.showTab('cpu'); else this.fitHome();
      return;
    }
    if (this.disposed || gen !== this.gen) return;
    let res;
    try { res = await O.fillOnline(this, box, note); } catch (err) { console.warn('[battle-arena] online tab', err); return; }
    if (!res || this.disposed || gen !== this.gen) return;
    ACTIVE_HINT = res.active;
    const n = this.root.querySelector('.ba-tab-n');
    if (n) { n.textContent = res.mine ? String(res.mine) : ''; n.hidden = !res.mine; }
    if (!this._tab) this.showTab(res.active ? 'online' : 'cpu');
    else this.fitHome();
  }

  /** "Online 2": how many challenges wait on this player (alert.js, one small read). */
  async paintOnlineBadge() {
    const gen = this.gen;
    let n = 0;
    try { const A = await import('./alert.js'); await A.check(); n = A.myTurnCount(); } catch { return; }
    if (gen !== this.gen) return;
    const b = this.root.querySelector('.ba-tab-n');
    if (!b) return;
    b.hidden = !n;
    b.textContent = String(n);
  }

  /** The rules this screen is about: the match on it (online = 5, an older save = its own), an online team pick, else today's. */
  rvNow() {
    if (this.screen === 'battle' && this.state) return this.state.rv || 1;
    if (this.screen === 'draft' && this.draftOpts && this.draftOpts.onFight) return RULES_VERSION;
    return NEXT_RULES;
  }

  showHelp() {
    const rv = this.rvNow(), r7on = rv >= 6;
    // Today's rules have 9 rows: two tabs, so no phone has to scroll (2026-12-28).
    const rows = (pics) => Object.entries(pics).map(([k, pic]) => `<div class="ba-help-row"><svg viewBox="0 0 160 64" class="ba-help-pic" aria-hidden="true">${pic()}</svg><span>${escapeHTML(t(k))}</span></div>`).join('');
    const el = document.createElement('div');
    el.className = 'gh-overlay ba-overlay';
    el.innerHTML = `
      <div class="gh-modal ba-help" role="dialog" aria-modal="true" aria-label="${t('help')}">
        <button type="button" class="gh-modal__close" data-role="close" aria-label="${t('close')}">&times;</button>
        <div class="gh-seg ba-seg ba-help-tabs" role="group">
          <button type="button" class="gh-seg__item" data-tab="basics" aria-pressed="true">${escapeHTML(t('helpTabBasics'))}</button>
          ${r7on ? `<button type="button" class="gh-seg__item" data-tab="more" aria-pressed="false">${escapeHTML(t('helpTabMore'))}</button>` : ''}
          <button type="button" class="gh-seg__item" data-tab="powers" aria-pressed="false">${escapeHTML(t('helpTabPowers'))}</button>
        </div>
        <div class="ba-help-pane" data-pane="basics">
          <p class="ba-help-goal">${t('helpGoal')}</p>
          ${rows(r7on ? { helpMatch: HELP_PICS.helpMatch, help7Off: HELP7_PICS.help7Off, help7Moves: HELP7_PICS.help7Moves, helpFull: HELP_PICS.helpFull, help7Carry: HELP7_PICS.help7Carry } : HELP_PICS)}
        </div>
        ${r7on ? `<div class="ba-help-pane" data-pane="more" hidden>${rows({ help7Aim: HELP7_PICS.help7Aim, helpBerry: HELP_PICS.helpBerry, help7Shop: HELP7_PICS.help7Shop, help7Bomb: HELP7_PICS.help7Bomb })}</div>` : ''}
        <div class="ba-help-pane" data-pane="powers" hidden>
          ${powerKeys(rv).map((k) => { const r7 = r7on && STRINGS.en[k + '_d7']; return `<div class="ba-pw-row"><b>${escapeHTML(t(r7 && STRINGS.en[k + '7'] ? k + '7' : k))}</b><span>${escapeHTML(t(r7 ? k + '_d7' : k + '_d'))}</span></div>`; }).join('')}
        </div>
      </div>`;
    this.root.appendChild(el);
    this.on(el.querySelector('[data-role="close"]'), 'click', () => el.remove());
    const tabs = el.querySelector('.ba-help-tabs');
    this.on(tabs, 'click', (e) => {
      const b = e.target.closest('[data-tab]');
      if (!b) return;
      for (const x of tabs.querySelectorAll('[data-tab]')) x.setAttribute('aria-pressed', String(x === b));
      for (const p of el.querySelectorAll('.ba-help-pane')) p.hidden = p.dataset.pane !== b.dataset.tab;
      el.querySelector('.ba-help').scrollTop = 0;
    });
  }

  // --- draft ------------------------------------------------------------------------------------
  /** The draft. Vs the computer by default; online passes `onFight(team)` (and `onBack`), and the
   *  player picks from THEIR OWN unlocked monsters either way. */
  renderDraft(opts = {}) {
    this.newScreen('draft');
    this.draftOpts = opts;
    const wins = totalWins();
    const unlocked = unlockedIds(wins);
    this.unlocked = unlocked;
    this.wins = wins;
    // Rules v6 vs the computer: the team pick is ONE AT A TIME (Matt, 2026-12-03: "Player locks in 1 monster, then the computer
    // picks 1 monster, then the player, then the computer. you cannot choose a monster that's already been chosen.").
    this.alt = !opts.onFight;
    this.foePicks = [];
    this.picks = this.alt ? [] : oneOfEach(this.settings.team.filter((id) => unlocked.includes(id)));
    // The same tiles as Monsters: name and power on each (Matt, 2026-11-14: "Why does this screen suck? We just redid the other one").
    const cells = MONSTERS.map((m) => this.tileHTML(m, true)).join('');
    this.root.innerHTML = `
      ${lobbyBG(true)}
      <div class="ba-draft${this.alt ? ' is-alt' : ''}">
        <div class="ba-draft-top">
          <button type="button" class="ba-iconbtn" data-role="back" aria-label="${t('back')}">${ICONS.back}</button>
          <div class="ba-slots">${this.alt ? `
            <div class="ba-slot" role="button" tabindex="0" data-slot="0"></div>
            <div class="ba-slot is-foe" role="button" tabindex="0" data-foe="0"></div>
            <div class="ba-slot" role="button" tabindex="0" data-slot="1"></div>
            <div class="ba-slot is-foe" role="button" tabindex="0" data-foe="1"></div>` : `
            <div class="ba-slot" role="button" tabindex="0" data-slot="0"></div>
            <div class="ba-slot" role="button" tabindex="0" data-slot="1"></div>`}
          </div>
          ${this.alt ? '' : '<span class="ba-iconbtn-spacer"></span>'}
        </div>
        <div class="ba-grid">${cells}</div>
        <div class="ba-draft-actions">
          <button type="button" class="ba-steelbtn" data-role="random">${t('random')}</button>
          <button type="button" class="ba-bigbtn" data-role="fight">${t('fight')}</button>
        </div>
      </div>`;
    this.paintDraft();
    this.armPickArt();
    const grid = this.root.querySelector('.ba-grid');
    const open = (e) => {
      const c = e.target.closest('.ba-pick');
      if (c) this.showCard(c.dataset.id, { draft: true });
    };
    this.on(grid, 'click', open);
    this.on(grid, 'keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e); } });
    this.on(this.root.querySelector('.ba-slots'), 'click', (e) => {
      const s = e.target.closest('.ba-slot');
      const id = s && (s.dataset.foe != null ? this.foePicks[Number(s.dataset.foe)] : this.picks[Number(s.dataset.slot)]);
      if (id) this.showCard(id, { draft: true });
    });
    this.on(this.root.querySelector('[data-role="back"]'), 'click', () => (opts.onBack ? opts.onBack() : this.renderHome()));
    this.on(this.root.querySelector('[data-role="random"]'), 'click', () => {
      if (this.alt) {
        const pool = this.unlocked.filter((id) => this.canAltPick(id));
        if (pool.length) this.altPick(pool[Math.floor(Math.random() * pool.length)]);
        return;
      }
      const pool = this.unlocked.slice();
      this.picks = [];
      while (this.picks.length < 2 && pool.length) {
        const id = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
        if (!this.picks.some((x) => BY_ID[x].el === BY_ID[id].el)) this.picks.push(id);   // never two of one element
      }
      this.paintDraft();
    });
    this.on(this.root.querySelector('[data-role="fight"]'), 'click', (e) => {
      if (this.picks.length !== 2 || (this.alt && this.foePicks.length !== 2)) return;
      // A set-aside match vs the computer would be thrown away: two taps, the button saying so.
      const btn = e.currentTarget;
      if (!opts.onFight && this.savedMatchPending() && btn.dataset.armed !== '1') { btn.dataset.armed = '1'; btn.textContent = t('quitLoss'); return; }
      this.settings.team = this.picks.slice();
      writeJSON(SETTINGS_KEY, this.settings);
      if (opts.onFight) opts.onFight(this.picks.slice());
      else this.startMatch(this.picks.slice(), this.alt ? this.foePicks.slice() : null);
    });
  }

  /** v6 alternating pick: may the player take this monster now? (not picked by anyone, not their own pick's element) */
  canAltPick(id) {
    const all = this.picks.concat(this.foePicks);
    return this.picks.length < 2 && this.picks.length <= this.foePicks.length && !all.includes(id)
      && !this.picks.some((x) => BY_ID[x].el === BY_ID[id].el) && this.unlocked.includes(id);
  }

  /** v6: the player locks in `id`; the computer answers with one of its own. */
  altPick(id) {
    if (!this.canAltPick(id)) return;
    this.picks.push(id);
    const foe = chooseOne(this.settings.diff, this.unlocked, this.picks.concat(this.foePicks), this.foePicks, Math.random, NEXT_RULES);
    if (foe) this.foePicks.push(foe);
    this.paintDraft();
    const slot = this.root.querySelector(`.ba-slot[data-foe="${this.foePicks.length - 1}"]`);
    if (slot && !reducedMotion()) slot.animate([{ transform: 'scale(.4)', opacity: 0 }, { transform: 'scale(1.1)', opacity: 1, offset: 0.7 }, { transform: 'scale(1)' }], { duration: 420, delay: 250, easing: 'ease-out', fill: 'backwards' });
  }

  paintDraft() {
    const slots = this.root.querySelectorAll('.ba-slot');
    slots.forEach((el) => {
      const foe = el.dataset.foe != null;
      const i = Number(foe ? el.dataset.foe : el.dataset.slot);
      const id = foe ? this.foePicks[i] : this.picks[i];
      el.classList.toggle('is-empty', !id);
      el.innerHTML = id ? `<div class="ba-slot-art">${monsterSVG(id)}</div><span class="ba-slot-gem">${elementBadge(BY_ID[id].el)}</span>` : '';
      el.setAttribute('aria-label', id ? BY_ID[id].name : String(i + 1));
    });
    for (const c of this.root.querySelectorAll('.ba-pick')) {
      const id = c.dataset.id;
      c.classList.toggle('is-on', this.picks.includes(id));
      c.classList.toggle('is-gone', !!this.alt && this.foePicks.includes(id));
      // Dimmed: the element of a picked monster is taken (a tap swaps it in instead).
      c.classList.toggle('is-taken', !this.picks.includes(id) && this.picks.some((x) => BY_ID[x] && BY_ID[id] && BY_ID[x].el === BY_ID[id].el));
    }
    const fight = this.root.querySelector('[data-role="fight"]');
    if (fight) fight.disabled = this.picks.length !== 2 || (this.alt && this.foePicks.length !== 2);
    const rnd = this.root.querySelector('[data-role="random"]');
    if (rnd && this.alt) rnd.disabled = this.picks.length >= 2;
  }

  /** Admin fix (2026-12-15, UI review): every tile's picture ONE size on the team pick and Monsters (it followed the 1-3 text
   *  lines, 7-45px against 90px locked silhouettes). The text block reserves 3 lines (CSS, .ba-adm); this sets the one size
   *  every picture gets, the smallest an unlocked tile can hold, so all 12 still fit without scrolling. */
  sizePickArt() {
    const grid = this.root.querySelector('.ba-draft .ba-grid');
    if (!grid || !admFix()) return;
    // Rows size to their content (CSS, .ba-adm): first measure them with no picture, then share what is left of the grid's
    // height equally as ONE picture size for all four rows (a locked row needs only the lock line, so it gives the rest away).
    grid.style.setProperty('--ba-pick-art', '0px');
    const H = grid.clientHeight;
    if (!H) return;
    const rows = new Map();
    for (const c of grid.querySelectorAll('.ba-pick')) { const r = c.getBoundingClientRect(); const k = Math.round(r.top); rows.set(k, Math.max(rows.get(k) || 0, r.height)); }
    const gap = parseFloat(getComputedStyle(grid).rowGap) || 0;
    const used = [...rows.values()].reduce((a, h) => a + h, 0) + gap * Math.max(0, rows.size - 1);
    const a = Math.floor((H - used) / Math.max(1, rows.size)) - 1;
    grid.style.setProperty('--ba-pick-art', Math.max(16, Math.min(90, a)) + 'px');
  }
  armPickArt() {
    if (!admFix()) return;
    this.sizePickArt();
    requestAnimationFrame(() => { if (!this.disposed) this.sizePickArt(); });
    if (!this.offViewport) this.offViewport = onViewportResize(() => this.sizePickArt());
  }

  /** One monster tile (the draft, Monsters). Locked: a black silhouette, a lock and the wins still to
   *  go; no name, no element. `named`: the name under the art (Monsters). */
  tileHTML(m, named = false) {
    const locked = !this.unlocked.includes(m.id);
    const more = locked ? m.unlock - (this.wins | 0) : 0;
    return `<div class="ba-pick${locked ? ' is-locked' : ''}" role="button" tabindex="0" data-id="${m.id}"
        aria-label="${locked ? t('locked') + ', ' + winsMore(more) : escapeHTML(m.name)}">
        <div class="ba-pick-art">${monsterSVG(m.id)}</div>
        ${locked ? '' : `<span class="ba-pick-gem">${elementBadge(m.el)}</span>`}
        ${locked ? `<span class="ba-pick-name is-lock">${ICONS.lock}${more}</span>` : named ? `<span class="ba-pick-name">${escapeHTML(m.name)}</span>
        <span class="ba-pick-pow">${tileLines(specialOf(m.id, false, this.rvNow()), this.rvNow()).map((l) => `<span>${escapeHTML(l)}</span>`).join('')}</span>` : ''}
      </div>`;
  }

  // --- monsters (2026-10-29, Matt: "view all of them and their abilities and evolved versions") ----
  /** Every monster. Unlocked: in full, tap = the card (both forms, their specials). Locked: only a
   *  silhouette and the wins still to go. Unlocks are read here, never stored. */
  renderMonsters() {
    this.newScreen('monsters');
    this.wins = totalWins();
    this.unlocked = unlockedIds(this.wins);
    this.root.innerHTML = `
      ${lobbyBG(true)}
      <div class="ba-draft ba-dex">
        <div class="ba-draft-top">
          <button type="button" class="ba-iconbtn" data-role="back" aria-label="${t('back')}">${ICONS.back}</button>
          <h2 class="ba-online-title">${t('monsters')}</h2>
          <span class="ba-iconbtn-spacer ba-dex-n">${this.unlocked.length}/${MONSTERS.length}</span>
        </div>
        <div class="ba-grid">${MONSTERS.map((m) => this.tileHTML(m, true)).join('')}</div>
      </div>`;
    for (const n of this.root.querySelectorAll('.ba-pick-name:not(.is-lock)')) fitText(n, 15);
    this.armPickArt();
    const grid = this.root.querySelector('.ba-grid');
    const open = (e) => {
      const c = e.target.closest('.ba-pick');
      if (c) this.showCard(c.dataset.id, { locked: c.classList.contains('is-locked') });
    };
    this.on(grid, 'click', open);
    this.on(grid, 'keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e); } });
    this.on(this.root.querySelector('[data-role="back"]'), 'click', () => this.renderHome());
  }

  /** A monster's card: the big art, element + charge, its special, and both forms side by side (tap
   *  one to see it). In the draft it carries Pick / Remove. A LOCKED monster (draft, Monsters) is
   *  only its silhouette and the wins still to go. */
  showCard(id, { draft = false, evolved = false, locked = false, rv = this.rvNow() } = {}) {
    const m = BY_ID[id];
    if (!m) return;
    if (draft) locked = !this.unlocked.includes(id);
    const el = document.createElement('div');
    el.className = 'gh-overlay ba-overlay';
    let evo = !!evolved;
    const body = () => {
      const sp = specialOf(id, evo, rv);
      const fx = effectLines(sp, rv);
      if (m.el === 'all') fx.push(t('fx_half'));
      return `
        <div class="ba-card-art${evo ? ' is-evo' : ''}">${monsterSVG(id, evo)}</div>
        <h2 class="ba-card-name">${escapeHTML(monName(id, evo))}</h2>
        <div class="ba-card-stats">
          <span class="ba-card-stat" aria-label="${t('el_' + m.el)} ${costOf(id, rv)}">${elementBadge(m.el)}<b>${costOf(id, rv)}</b></span>
        </div>
        <div class="ba-card-sp">
          <b class="ba-card-spname">${t('sp_' + id + (evo ? '_evo' : ''))}</b>
          <span class="ba-card-fx">${fx.join(' · ')}</span>
        </div>`;
    };
    const form = (e) => `<button type="button" class="ba-form" data-evo="${e ? 1 : 0}" aria-pressed="${evo === e}"
        aria-label="${t(e ? 'evolved' : 'normal')}: ${escapeHTML(monName(id, e))}">${monsterSVG(id, e)}</button>`;
    const action = !draft || locked || (this.alt && !this.canAltPick(id)) ? '' : `<button type="button" class="ba-bigbtn" data-role="pick">${this.picks.includes(id) ? t('remove') : t('pick')}</button>`;
    el.innerHTML = locked ? `
      <div class="gh-modal ba-card is-locked" role="dialog" aria-modal="true" aria-label="${t('locked')}">
        <button type="button" class="gh-modal__close" data-role="close" aria-label="${t('close')}">&times;</button>
        <div class="ba-card-body"><div class="ba-card-art">${monsterSVG(id)}</div><h2 class="ba-card-name">???</h2></div>
        <p class="ba-card-lock">${ICONS.lock}<span>${winsMore(m.unlock - (this.wins | 0))}</span></p>
      </div>` : `
      <div class="gh-modal ba-card" role="dialog" aria-modal="true" aria-label="${escapeHTML(m.name)}" style="--ba-el:${ELEMENT_COLOR[m.el]}">
        <button type="button" class="gh-modal__close" data-role="close" aria-label="${t('close')}">&times;</button>
        <div class="ba-card-body">${body()}</div>
        <div class="ba-card-forms" role="group">${form(false)}<span class="ba-card-arrow" aria-hidden="true">${ICONS.arrow}</span>${form(true)}</div>
        ${action}
      </div>`;
    this.root.appendChild(el);
    const fitAll = () => { for (const p of el.querySelectorAll('.ba-card-fx, .ba-card-spname, .ba-card-name')) fitText(p, p.classList.contains('ba-card-name') ? 26 : 15); };
    fitAll();
    const close = () => el.remove();
    this.on(el, 'click', (e) => { if (e.target === el) close(); });
    this.on(el.querySelector('[data-role="close"]'), 'click', close);
    this.on(el.querySelector('.ba-card-forms'), 'click', (e) => {
      const b = e.target.closest('.ba-form');
      if (!b || (b.dataset.evo === '1') === evo) return;
      evo = b.dataset.evo === '1';
      for (const x of el.querySelectorAll('.ba-form')) x.setAttribute('aria-pressed', String(x === b));
      el.querySelector('.ba-card-body').innerHTML = body();
      fitAll();
      if (!reducedMotion()) el.querySelector('.ba-card-art').animate([{ transform: 'scale(.6)', filter: 'brightness(3)' }, { transform: 'scale(1)', filter: 'none' }], { duration: 320, easing: 'cubic-bezier(.2,.8,.3,1.3)' });
    });
    const pick = el.querySelector('[data-role="pick"]');
    this.on(pick, 'click', () => {
      if (this.alt) { close(); this.altPick(id); return; }
      // Never two of one element (Matt, 2026-11-14: "You shouldn't be able to choose 2 of the same"): picking a monster of a
      // picked one's element SWAPS them.
      const same = this.picks.find((x) => x !== id && BY_ID[x].el === BY_ID[id].el);
      if (this.picks.includes(id)) this.picks = this.picks.filter((x) => x !== id);
      else if (same) this.picks = this.picks.map((x) => (x === same ? id : x));
      else if (this.picks.length < 2) this.picks.push(id);
      else this.picks = [this.picks[1], id];
      this.paintDraft();
      close();
    });
  }

  // --- a match ----------------------------------------------------------------------------------
  startMatch(team, foeGiven = null) {
    this.settleSavedMatch();
    const unlocked = unlockedIds(totalWins());
    const foe = foeGiven && foeGiven.length === 2 ? foeGiven : chooseTeam(this.settings.diff, unlocked, team);
    const rv = NEXT_RULES;
    const rnd = () => { try { return (crypto.getRandomValues(new Uint32Array(1))[0]) >>> 0; } catch { return Math.floor(Math.random() * 4294967296) >>> 0; } };
    // The first-match tutorial (Matt, 2026-11-16: "the 3 in a row will show 3 tiles that match one of their selected monsters,
    // right? regardless of what they choose?"): while its first swap is unseen, the player moves first, on a board that has a
    // 3 in a row of their own colour (a seed is a seed: the board is still the RNG's, just one of the many that has one).
    const tutorial = !this.tipSeen('doSwap');
    const first = tutorial ? ME : this.settings.nextFirst;
    let seed = rnd(), state = E.newMatch({ seed, teams: [team, foe], first, rv });
    for (let k = 0; tutorial && k < 60 && !ownLine(state, team); k++) { seed = rnd(); state = E.newMatch({ seed, teams: [team, foe], first, rv }); }
    this.diff = this.settings.diff;
    this.link = null;
    this.state = this.canon = state;
    this._bstart = { seed, team: team.slice(), foe: foe.slice(), first, tutorial: tutorial ? 1 : 0 };   // private play data (2026-11-16)
    this._bj = { mv: [], t0: Date.now(), res: 0 };
    this.recorded = false;
    // Quitting is a loss once the board is shown (2026-10-29, second pass, Matt): re-dealing a bad
    // board, or quitting after the computer's opening move, was free until the player had moved.
    this.pm = true;
    this.save();
    this.renderBattle();
  }

  /** A match vs the computer waiting in the save while it is not on the screen (the online screens
   *  took the mount, then Back > Play): a new match used to overwrite it for free. Now its result is
   *  recorded first, once: the loss, or the win a save whose last move won still owes. */
  savedMatchPending() {
    const save = readSave();
    if (!save) return null;
    if (!this.link && this.state && this.state.winner == null) return null;   // that match is on screen: the menu's routes settle it
    return save;
  }
  settleSavedMatch() {
    const save = this.savedMatchPending();
    if (!save) return;
    this.clearSave();
    const won = save.state.winner != null ? save.state.winner === ME : false;
    try {
      const st = withMode(() => (modeOf(save.state)), save.diff, () => recordResult('battlearena', save.diff, won), () => ({ detail: () => matchDetail(save.state, ME), log: () => ({ end: save.state.winner != null ? 'over' : 'quit', saved: 1, n: save.state.moveNo | 0, first: save.state.first, win: save.state.winner, hp: save.state.sides.map((q) => q.hp | 0) }) }));
      if (!st) console.warn('[battle-arena] set-aside match not recorded (rate gate or store refused it)');
    } catch (err) { console.error('[battle-arena] set-aside match not recorded', err); }
  }

  resume(save) {
    this.diff = save.diff;
    this.link = null;
    this.state = this.canon = save.state;
    // Private play data: a save from 2026-11-23 on carries its start and moves (`bs`/`bj`), so the whole match is logged;
    // an older save logs from the resume (`res: 1`). `rz` counts resumes.
    const bj = save.bj && Array.isArray(save.bj.mv) ? save.bj : null;
    this._bstart = save.bs && typeof save.bs === 'object' ? save.bs : null;
    this._bj = bj ? { mv: bj.mv.slice(0, 300), t0: Date.now() - (+bj.el || 0), res: bj.res | 0, rz: (bj.rz | 0) + 1, rzAt: bj.mv.length, rzT: Date.now() } : { mv: [], t0: Date.now(), res: 1, rz: 1, rzAt: 0, rzT: Date.now() };   // rzAt/rzT: moves kept and when this resume began (2026-11-25)
    this.recorded = false;
    this.pm = !!save.pm;
    this.renderBattle();
  }

  /** An ONLINE match (online-ui.js): `canon` is the stored-frame state to start the screen on;
   *  `queue` the other person's entries still to animate on it (a challenge's latest run). */
  startOnline(link, canon, queue = []) {
    if (this.link && this.link !== link) { try { this.link.destroy(); } catch {} }
    this.link = link;
    this._bstart = null; this._bj = { mv: [], t0: Date.now(), res: 0 };   // private play data (2026-11-16)
    this.diff = 'mp';
    this.canon = canon;
    this.state = this.view(canon);
    this.recorded = false;
    this.inbox = queue.slice();
    this.renderBattle();
  }

  /** What the screen draws: the stored state, mirrored when this phone plays side 'b'. */
  view(canon) { return this.link && this.link.seat === 1 ? mirror(canon) : canon; }

  /** Apply a move given in SCREEN terms (side ME / CPU) to the stored state. Returns the engine's
   *  answer with `state`/`events` in screen terms plus `canon` and the stored-frame `move`. */
  step(move) {
    const flip = !!(this.link && this.link.seat === 1);
    const cmove = { ...move, side: flip ? 1 - move.side : move.side };
    const res = E.apply(this.canon || this.state, cmove);
    if (!res.ok) return res;
    return { ok: true, canon: res.state, state: flip ? mirror(res.state) : res.state, events: flip ? mirrorEvents(res.events) : res.events, move: cmove };
  }

  save() {
    if (!this.state || this.link) return;            // the one save slot is the match vs the computer
    // `bs` / `bj` (2026-11-23, Matt: "make sure you're tracking every detail of every game"): the match's start and its moves
    // so far ride in the save, so a match closed and resumed later still logs its seed, both teams and EVERY move (it used to
    // log only the moves after the resume). `el` = play time so far (time away from the app is not counted). Additive fields.
    const bj = this._bj ? { mv: this._bj.mv, el: Math.max(0, Date.now() - this._bj.t0), res: this._bj.res | 0, rz: this._bj.rz | 0 } : null;
    writeJSON(SAVE_KEY, { v: 1, diff: this.diff, state: this.state, pm: !!this.pm, bs: this._bstart || null, bj });
  }
  clearSave() { try { localStorage.removeItem(SAVE_KEY); } catch {} }

  get foeName() {
    const p = (() => { try { return loadProfile(); } catch { return null; } })();
    const o = p && Array.isArray(p.opponents) ? p.opponents[0] : null;
    return (o && o.name) || t('computer');
  }

  // --- the battle screen --------------------------------------------------------------------------
  // Modelled on the reference recordings: the two teams' panels across the top (avatar, HP, berries)
  // with the move hexes between them, the four monsters on a stage (the other team on the LEFT, the
  // player on the RIGHT, facing each other), the board below. Every engine event is a beat of
  // animation: gems glow and burst, orbs fly to the monster they charge, a special is a full-width
  // banner then an attack and a hit, a turn change is a banner across the stage.
  renderBattle() {
    const gen = this.newScreen('battle');
    const prof = (() => { try { return loadProfile(); } catch { return null; } })();
    // Online: the other person by their PROFILE name and emoji, on the LEFT (never "You").
    const them = this.link ? this.link.them : null;
    this.names = [myName(), them ? (them.name || '?') : this.foeName];
    this.avatars = [(prof && prof.emoji) || '🙂', them ? (them.emoji || '🙂') : '🤖'];
    // The reference's top bar: each side shows its berries over its HP (big), then its avatar with
    // the name under it; the other team LEFT, the player RIGHT; MOVES in the middle under the clock.
    const team = (sd) => `
      <div class="ba-team" data-side="${sd}">
        <div class="ba-avatar"><span>${escapeHTML(this.avatars[sd])}</span></div>
        <div class="ba-info">
          <span class="ba-name">${escapeHTML(this.names[sd])}</span>
          ${sd === ME ? `<span class="ba-yourturn" hidden>${escapeHTML(t('yourTurn'))}</span>` : ''}
          <div class="ba-counts">
            <span class="ba-stat ba-stat-hp"><b class="ba-hp-n"></b>${ICONS.heart}</span>
            <span class="ba-stat ba-stat-berry"><b class="ba-berry-n"></b>${ICONS.berry}</span>
            <span class="ba-badges"></span>
          </div>
        </div>
      </div>`;
    const mon = (sd, mi) => `
      <div class="ba-mon ${mi === 0 ? 'is-back' : 'is-front'}" data-side="${sd}" data-mon="${mi}" role="button" tabindex="0">
        <div class="ba-plat"></div>
        <div class="ba-mon-art"><div class="ba-mon-bob"></div><span class="ba-shield" hidden aria-hidden="true"><b class="ba-shield-n">${ICONS.shield}<i></i></b></span></div>
        <div class="ba-bar"><span class="ba-bar-gem"></span><span class="ba-bar-track"><i class="ba-bar-fill"></i><span class="ba-bar-txt"></span></span></div>
        <span class="ba-evo-pill" hidden>${ICONS.berry}<b>${t('evolve')}</b></span>
      </div>`;
    this.root.innerHTML = `
      <div class="ba-battle${this.link && this.link.foeUnknown ? ' is-foe-unknown' : ''}">
        <div class="ba-arena-bg" aria-hidden="true">${arenaSVG()}</div>
        <div class="ba-floor" aria-hidden="true"></div>
        <div class="ba-scene">
          <!-- Two rows (2026-11-14, Matt circled the old one-row bar: the numbers sat against the Hub and menu buttons).
               Row 1: the hub's button, chat (online), TEST, stage, menu. Row 2: the two teams, MOVES between them. -->
          <div class="ba-hubrow">
            <span class="ba-hubspace"></span>
            <span class="ba-chatslot"><span class="ba-presence" hidden></span></span>
            <span class="ba-rowgap"></span>
            ${(this.state.rv || 1) >= 6 && !this.link ? `<button type="button" class="ba-iconbtn ba-shopbtn" aria-label="${escapeHTML(t('shop'))}">${ICONS.berry}<b class="ba-shop-n"></b></button>` : ''}
            <button type="button" class="ba-iconbtn ba-stagebtn" aria-label="${escapeHTML(t('stage'))}">${(this.state.rv || 1) >= 7 ? ICONS.flag : gemSVG('bomb', this.calmBombs() ? null : 5)}</button>
            <button type="button" class="ba-iconbtn ba-menu" aria-label="${t('menu')}">${ICONS.menu}</button>
          </div>
          <div class="ba-teamrow">
            ${team(CPU)}
            <div class="ba-center">
              <!-- The hexes ARE the moves left (aria-label says so): no "MOVES" word, and the live clock is an icon + seconds
                   (2026-11-14; "MOVIMIENTOS" alone was wider than a phone could give the middle). -->
              <div class="ba-movesbox"><div class="ba-moves" aria-live="polite"></div>
                <div class="ba-clock" hidden aria-label="${escapeHTML(t('timer'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="8.5" fill="none" stroke="currentColor" stroke-width="2.6"/><path d="M12 13V8.5M9.5 2.5h5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg><b class="ba-clock-n"></b></div></div>
            </div>
            ${team(ME)}
          </div>
          <div class="ba-field">${mon(CPU, 0)}${mon(CPU, 1)}${mon(ME, 0)}${mon(ME, 1)}</div>
        </div>
        <div class="ba-boardwrap"><div class="ba-board" role="application" aria-label="${t('board')}"></div></div>
        <div class="ba-fx" aria-hidden="true"></div>
      </div>`;
    for (const sd of [0, 1]) {
      this.state.sides[sd].mons.forEach((m, mi) => {
        const el = this.monEl(sd, mi);
        const def = BY_ID[m.id];
        el.querySelector('.ba-mon-bob').innerHTML = monsterSVG(m.id, m.evo);
        el.querySelector('.ba-mon-bob').dataset.evo = m.evo ? '1' : '0';
        el.querySelector('.ba-bar-gem').innerHTML = elementBadge(def.el);
        el.style.setProperty('--ba-el', def.el === 'all' ? '#C9A2F0' : ELEMENT_COLOR[def.el]);
        el.classList.toggle('is-all', def.el === 'all');
      });
    }
    this.hpShown = this.state.sides.map((x) => x.hp);
    this.bindBoard();
    this.on(this.root.querySelector('.ba-menu'), 'click', () => this.showPause());
    this.on(this.root.querySelector('.ba-stagebtn'), 'click', () => this.showStage());
    this.on(this.root.querySelector('.ba-field'), 'click', (e) => this.onMonTap(e));
    const myBerries = this.sideEl(ME) && this.sideEl(ME).querySelector('.ba-stat-berry');
    if (myBerries) this.on(myBerries, 'click', () => this.showShop());
    const shopBtn = this.root.querySelector('.ba-shopbtn');
    if (shopBtn) this.on(shopBtn, 'click', () => this.showShop());
    this.offViewport = onViewportResize(() => this.fit());
    this.fit();
    this.buildTiles();
    this.ui = null;
    this.syncAll();
    this.timed = !!(this.link && this.link.timed);   // the clock is for live rooms only (Matt)
    this.timerLeft = TURN_SECONDS;
    this.lastAct = Date.now();
    this.startClock(gen);
    requestAnimationFrame(() => { if (gen === this.gen) { this.fit(); this.placeAll(); } });
    const fresh = this.state.moveNo === 0 && this.state.turnNo === 1 && !this.inbox.length;
    // A new match opens behind SHUT doors (stageIntro names the stage on them, then opens them).
    if (fresh && !reducedMotion()) {
      const doors = document.createElement('div');
      doors.className = 'ba-doors';
      doors.innerHTML = '<div class="ba-door"></div><div class="ba-door"></div>';
      this.root.querySelector('.ba-battle').appendChild(doors);
    }
    if (this.link) { try { this.link.mountChat(this); } catch (err) { console.warn('[battle-arena] chat', err); } }
    this.busy = true;
    (async () => {
      await this.sleep(250);
      if (gen !== this.gen) return;
      if (fresh) {
        await this.stageIntro();
        if (gen !== this.gen) return;
        await this.turnBanner(this.state.turn);
        if (gen !== this.gen) return;
      }
      this.busy = false;
      this.timerLeft = TURN_SECONDS;
      this.next();
    })();
  }

  sideEl(sd) { return this.root.querySelector(`.ba-team[data-side="${sd}"]`); }
  monEl(sd, mi) { return this.root.querySelector(`.ba-mon[data-side="${sd}"][data-mon="${mi}"]`); }

  /** Board cell size and monster size, measured from the space really there. */
  fit() {
    this.fitHome();
    if (this._tip) requestAnimationFrame(() => this.placeTip());
    const battle = this.root.querySelector('.ba-battle');
    const field = this.root.querySelector('.ba-field');
    if (!battle || !field) return;
    const W = battle.clientWidth, H = battle.clientHeight;
    if (!W || !H) { this.later(() => this.fit(), 50); return; }
    const byW = Math.floor((Math.min(W, 520) - 16) / E.COLS);
    const byH = Math.floor((H * 0.40) / E.ROWS);
    const cell = Math.max(34, Math.min(66, byW, byH));
    this.cell = cell;
    battle.style.setProperty('--ba-cell', cell + 'px');
    const fH = field.clientHeight, fW = field.clientWidth;
    // The floor starts just under the back monsters' tanks (the scene follows the layout).
    const floor = this.root.querySelector('.ba-floor');
    if (floor) floor.style.top = Math.round(field.offsetTop + fH * 0.47) + 'px';
    const art = Math.max(56, Math.min(150, Math.floor((fH - 2 * 30) / 1.9), Math.floor(fW * 0.3)));
    battle.style.setProperty('--ba-art', art + 'px');
    this.placeAll();
  }

  // --- the board ----------------------------------------------------------------------------------
  xy(i) { return `translate(${E.colOf(i) * this.cell}px, ${E.rowOf(i) * this.cell}px)`; }

  makeTile(tile) {
    const el = document.createElement('div');
    el.className = 'ba-tile';
    el.dataset.id = tile.id;
    el.dataset.k = tile.k;
    if (tile.k === 'bomb') el.dataset.n = String(tile.n);
    el.innerHTML = `<div class="ba-gem">${gemSVG(tile.k, tile.n)}</div>`;
    return el;
  }

  setTileArt(el, tile) {
    el.dataset.k = tile.k;
    if (tile.k === 'bomb') el.dataset.n = String(tile.n); else delete el.dataset.n;
    el.innerHTML = `<div class="ba-gem">${gemSVG(tile.k, tile.n)}</div>`;
  }

  buildTiles() {
    const board = this.root.querySelector('.ba-board');
    if (!board) return;
    board.innerHTML = '';
    this.tiles = new Map();
    this.state.board.forEach((tile, i) => {
      const el = this.makeTile(tile);
      el.style.transform = this.xy(i);
      board.appendChild(el);
      this.tiles.set(tile.id, el);
    });
  }

  placeAll() {
    if (!this.state || this.screen !== 'battle') return;
    this.state.board.forEach((tile, i) => {
      const el = this.tiles.get(tile.id);
      if (el) el.style.transform = this.xy(i);
    });
  }

  /** Make the DOM match the state exactly (after animations, on resume, as a guard against drift). */
  syncTiles(board = this.state.board) {
    const host = this.root.querySelector('.ba-board');
    if (!host) return;
    const keep = new Set();
    board.forEach((tile, i) => {
      keep.add(tile.id);
      let el = this.tiles.get(tile.id);
      if (!el || !el.isConnected) {
        el = this.makeTile(tile);
        host.appendChild(el);
        this.tiles.set(tile.id, el);
      } else if (el.dataset.k !== tile.k || (tile.k === 'bomb' && el.dataset.n !== String(tile.n))) {
        this.setTileArt(el, tile);
      }
      el.style.transform = this.xy(i);
      el.style.opacity = '';
      el.classList.remove('is-sel', 'is-cpu', 'is-hint', 'is-glow');
    });
    for (const [id, el] of this.tiles) {
      if (!keep.has(id)) { el.remove(); this.tiles.delete(id); }
    }
    for (const el of host.querySelectorAll('.ba-tile')) if (!keep.has(Number(el.dataset.id))) el.remove();
  }

  cellAt(clientX, clientY) {
    const board = this.root.querySelector('.ba-board');
    const r = board.getBoundingClientRect();
    const c = Math.floor((clientX - r.left) / this.cell);
    const row = Math.floor((clientY - r.top) / this.cell);
    if (c < 0 || c >= E.COLS || row < 0 || row >= E.ROWS) return -1;
    return E.idx(row, c);
  }

  canInput() {
    const s = this.state;
    return !!s && this.screen === 'battle' && !this.busy && s.winner == null && s.turn === ME && !s.wait && !(this._tip && this._tip.block);
  }

  /** Swipe a tile into its neighbour, or tap one then the other. Bound to the board only. */
  bindBoard() {
    const board = this.root.querySelector('.ba-board');
    let start = null;
    const down = (e) => {
      if (!this.canInput()) return;
      const i = this.cellAt(e.clientX, e.clientY);
      if (i < 0) return;
      this.poke();
      start = { i, x: e.clientX, y: e.clientY, id: e.pointerId };
      try { board.setPointerCapture(e.pointerId); } catch {}
      if (e.cancelable) e.preventDefault();
    };
    const move = (e) => {
      if (!start || e.pointerId !== start.id) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < this.cell * 0.3) return;
      const i = start.i;
      start = null;
      let j;
      if (Math.abs(dx) > Math.abs(dy)) j = dx > 0 ? (E.colOf(i) < E.COLS - 1 ? i + 1 : -1) : (E.colOf(i) > 0 ? i - 1 : -1);
      else j = dy > 0 ? (E.rowOf(i) < E.ROWS - 1 ? i + E.COLS : -1) : (E.rowOf(i) > 0 ? i - E.COLS : -1);
      this.select(null);
      if (j >= 0) this.trySwap(i, j);
    };
    const up = (e) => {
      if (!start || e.pointerId !== start.id) return;
      const i = start.i;
      start = null;
      this.tapCell(i);
    };
    const cancel = () => { start = null; };
    this.on(board, 'pointerdown', down);
    this.on(board, 'pointermove', move);
    this.on(board, 'pointerup', up);
    this.on(board, 'pointercancel', cancel);
  }

  /** The player did something: the hint waits again. */
  poke() {
    this.lastAct = Date.now();
    for (const el of this.root.querySelectorAll('.ba-tile.is-hint')) el.classList.remove('is-hint');
  }

  tapCell(i) {
    if (!this.canInput()) return;
    if (this.sel == null) { this.select(i); return; }
    if (this.sel === i) { this.select(null); return; }
    if (E.adjacent(this.sel, i)) { const a = this.sel; this.select(null); this.trySwap(a, i); return; }
    this.select(i);
  }

  select(i) {
    if (this.sel != null) {
      const t0 = this.state.board[this.sel];
      const el = t0 && this.tiles.get(t0.id);
      if (el) el.classList.remove('is-sel');
    }
    this.sel = i;
    if (i != null) {
      const el = this.tiles.get(this.state.board[i].id);
      if (el) el.classList.add('is-sel');
    }
  }

  async trySwap(a, b) {
    if (!this.canInput()) return;
    this.poke();
    if (!this.guideAllows(a, b)) { await this.badSwap(a, b); return; }   // the tutorial asked for a particular swap
    const res = this.step({ type: 'swap', a, b, side: ME });
    if (!res.ok) {
      if (res.error === 'no-match') await this.badSwap(a, b);
      return;
    }
    if (!this.link) this.pm = true;
    await this.commit(res, true);
  }

  /** An illegal swap: the two tiles trade places and snap back. Costs nothing. */
  async badSwap(a, b) {
    const gen = this.gen;
    this.busy = true;
    const ea = this.tiles.get(this.state.board[a].id), eb = this.tiles.get(this.state.board[b].id);
    const go = (el, from, to) => el && el.animate([{ transform: this.xy(from) }, { transform: this.xy(to), offset: 0.45 }, { transform: this.xy(to), offset: 0.55 }, { transform: this.xy(from) }],
      { duration: SWAP_MS * 2.6, easing: 'ease-in-out' });
    go(ea, a, b); go(eb, b, a);
    await this.sleep(SWAP_MS * 2.6);
    if (gen === this.gen) this.busy = false;
  }

  /** A legal move: keep the new state (saved at once), then tell its story. */
  async commit(res, mine = false) {
    const gen = this.gen;
    if (mine) { this.hideTip(true); this._myMoves = (this._myMoves | 0) + 1; }
    this._playingMine = mine;
    this.state = res.state;
    this.canon = res.canon || res.state;
    try {   // private play data (2026-11-16): every move, both sides, in order
      const m = res.move || res.lg;
      if (m) {
        if (!this._bj) this._bj = { mv: [], t0: Date.now(), res: 1 };
        // v6 decisions: 'a' aim (quadrant), 'k' a bomb's pieces (monster or 'b'), 'b' the berry shop (item).
        const code = { swap: 's', evolve: 'e', aim: 'a', pick: 'k', buy: 'b' }[m.type] || 'p';
        const arg = m.type === 'swap' ? m.a : m.type === 'aim' ? m.q : m.type === 'pick' ? m.to : m.type === 'buy' ? m.item : m.mon;
        if (this._bj.mv.length < 300) this._bj.mv.push([m.side, code, arg, m.type === 'swap' ? m.b : null, this.canon.moveNo | 0, Date.now() - this._bj.t0]);
      }
    } catch { /* logging never blocks play */ }
    this.save();
    // Online: this player's move goes out the moment it is made (before its animation), so the
    // other phone can start showing it while this one still is.
    if (mine && this.link && res.move) {
      try { this.link.send(entryOf(res.move), this.canon); } catch (err) { console.error('[battle-arena] could not send the move', err); }
    }
    this.busy = true;
    try {
      await this.play(res.events, gen);
    } catch (err) {
      console.error('[battle-arena] animation failed', err);
    }
    if (gen !== this.gen) return;
    this.syncTiles();
    this.syncAll();
    this.busy = false;
    this.lastAct = Date.now();
    this.timerLeft = TURN_SECONDS;     // the clock is per move
    this.next();
  }

  /** What happens now: the computer moves, the player chooses an evolution, or the match ends. */
  next() {
    const s = this.state;
    if (!s || this.screen !== 'battle' || this.busy) return;
    if (s.winner != null) { this.hideTip(false); this.finish(); return; }
    const fresh = this._prevTurn !== s.turn;
    this._prevTurn = s.turn;
    if (s.turn !== ME && !(this._tip && this._tip.tg.note)) this.hideTip(false);
    if (s.turn === CPU) {
      if (fresh) this.theirTurnNote();
      if (this.link) this.pumpRemote(); else this.cpuTurn();
      return;
    }
    if (fresh) this._myTurns = (this._myTurns | 0) + 1;
    if (this._tip && this._tip.tg.note) this.hideTip(true);
    this.syncAll();
    if (s.wait && s.wait.side === ME) { this.askWait(); return; }
    this.checkTips();
  }

  // --- the first-match tutorial (2026-11-15/16) ----------------------------------------------------------------------------
  // Matt: Ana "didn't really know what was going on ... 4+ things give you an extra turn ... what the berries did ... how many
  // turns she had left ... health"; then (2026-11-16): "tell them to do it ... have them collect them ... we should do that
  // everywhere". So each thing the player can DO is a guided step: "Swap these two ..." (the two tiles ringed, an arrow, the
  // line boxed; no Got it, only that swap works), the real match plays out, then a tip explains what just happened with the
  // real numbers. What cannot be done (whose monsters, the arena, the other side's turn, powers) is a short tip with Got it.
  // Each shows ONCE per phone (`settings.tips`, a preference) and is reported (js/tips-log.js -> players/<id>/tips).
  // Guided steps only against the computer (never forced online); a timed live room never blocks.
  // Mockups: docs/mockups/battle-arena-tutorial/.

  /** My two monsters' gem kinds. */
  myKinds() {
    const els = this.state.sides[ME].mons.map((m) => (BY_ID[m.id] || {}).el).filter(Boolean);
    return els.includes('all') ? ELEMENTS.slice() : els;
  }

  /** A swap that makes a line: { from, into, line } (the tile at `from` moves to `into`, completing `line`), else null.
   *  kinds: allowed kinds of the line; min: shortest line; longest: prefer the longest (else the shortest);
   *  nearBomb: the line must touch a bomb (and so set it off). Moves that pick up a bomb are left out. */
  tipMove({ min = 3, kinds = null, longest = false, nearBomb = false } = {}) {
    const s = this.state;
    let best = null;
    for (const mv of E.legalMoves(s)) {
      if (s.board[mv.a].k === 'bomb' || s.board[mv.b].k === 'bomb') continue;
      const b = s.board.slice();
      const t = b[mv.a]; b[mv.a] = b[mv.b]; b[mv.b] = t;
      for (const g of E.matchGroups(E.findRuns(b))) {
        if (kinds && !kinds.includes(g.k)) continue;
        const into = g.cells.has(mv.a) ? mv.a : g.cells.has(mv.b) ? mv.b : -1;
        if (into < 0) continue;
        const run = g.runs.find((r) => r.cells.includes(into)) || g.runs[0];
        if (run.cells.length < min) continue;
        if (nearBomb && !run.cells.some((c) => [c - E.COLS, c + E.COLS, E.colOf(c) > 0 ? c - 1 : -1, E.colOf(c) < E.COLS - 1 ? c + 1 : -1]
          .some((j) => j >= 0 && j < E.N && b[j] && b[j].k === 'bomb'))) continue;
        const len = run.cells.length;
        if (!best || (longest ? len > best.line.length : len < best.line.length)) best = { line: run.cells.slice(), from: into === mv.a ? mv.b : mv.a, into };
      }
    }
    return best;
  }

  /** A guided step's target. */
  guideOf(mv) {
    return { guide: mv, parts: [{ cells: mv.line, line: true }, { cells: [mv.from], round: true, point: true }, { cells: [mv.into], round: true }] };
  }

  tips() { return this.settings.tips2 || (this.settings.tips2 = {}); }
  tipSeen(id) { return !!this.tips()[id]; }

  /** The tip that should show now, or null: { id, tg, rows }. Rows = one idea per line (Matt, 2026-11-16: "nothing is cleanly
   *  separated by rows"); a row is a string or { icon, text }. In order; the guided ones at most one a turn, from the 2nd turn.
   *  `tg.prompt`: no button, it ends with "Make your next move." and goes with that move. */
  nextTip() {
    const s = this.state, me = s.sides[ME], foe = s.sides[CPU];
    const root = this.root;
    const offline = !this.link;
    const may = (id) => !this.tipSeen(id);
    const el1 = (el, extra) => (el && el.isConnected ? { parts: [{ el, point: true, ...extra }] } : null);
    const guidedTurn = offline && this._myTurns >= 2 && this._guidedOn !== this._myTurns && s.movesLeft >= 1;
    const nm = (mi) => monName(me.mons[mi].id, me.mons[mi].evo);
    const NEXT = t('tip_nextMove');
    const prompt = (tg) => ({ ...tg, prompt: true });
    const them = offline ? null : this.names[CPU];
    // 1. Health.
    if (may('health')) {
      const hp = [0, 1].map((sd) => this.sideEl(sd) && this.sideEl(sd).querySelector('.ba-stat-hp'));
      if (hp.every(Boolean)) return { id: 'health', rows: [t('tip_health1', { n: me.maxHp || 80 }), t('tip_health2')], tg: { parts: hp.map((el) => ({ el, point: true })) } };
    }
    // 2. Moves (and the extra one).
    if (may('moves')) {
      const r = el1(root.querySelector('.ba-moves'));
      if (r) return { id: 'moves', rows: [t('tip_moves1'), t('tip_moves2')], tg: r };
    }
    // 3. Whose monsters.
    if (may('yours')) {
      const els = [this.monEl(ME, 0), this.monEl(ME, 1)];
      if (els.every(Boolean)) return { id: 'yours', rows: [t('tip_yours')], tg: { parts: els.map((el) => ({ el, point: true })) } };
    }
    // 4. What each side's monsters eat.
    if (may('food')) {
      const gemEl = (sd, mi) => this.monEl(sd, mi) && this.monEl(sd, mi).querySelector('.ba-bar-gem');
      const parts = [[ME, 0], [ME, 1], [CPU, 0], [CPU, 1]].map(([sd, mi]) => gemEl(sd, mi));
      const kinds = (side) => [...new Set(side.mons.map((m) => (BY_ID[m.id] || {}).el).filter(Boolean))];
      const icons = (side) => kinds(side).map((el) => `<span class="ba-coach-ico">${elementBadge(el)}</span>`).join('');
      if (parts.every(Boolean)) return { id: 'food', rows: [{ icon: icons(me), text: t('tip_food1') }, { icon: icons(foe), text: them ? t('tip_food2vs', { name: them }) : t('tip_food2') }], tg: { parts: parts.map((el) => ({ el, point: true })) } };
    }
    // 5. The first swap, done by the player (before any other move).
    if (may('doSwap') && offline && !this._myMoves) {
      const mv = this.tipMove({ kinds: this.myKinds() }) || this.tipMove({ kinds: ELEMENTS });
      if (mv) return { id: 'doSwap', rows: [t('tip_doSwap')], tg: this.guideOf(mv) };
    }
    // 6. What the gems did.
    if (may('charged')) {
      const mi = me.mons.findIndex((m) => m.energy > 0 && m.energy < costOf(m.id, s.rv || 1));
      const bar = mi >= 0 && this.monEl(ME, mi) && this.monEl(ME, mi).querySelector('.ba-bar');
      if (bar) {
        const m = me.mons[mi], el = (BY_ID[m.id] || {}).el;
        return { id: 'charged', rows: [{ icon: el && el !== 'all' ? `<span class="ba-coach-ico">${elementBadge(el)}</span>` : '', text: t('tip_charged1', { name: nm(mi) }) },
          t('tip_charged2', { n: m.energy, max: costOf(m.id, s.rv || 1) }), t('tip_charged3', { name: nm(mi) })], tg: { parts: [{ el: bar, point: true }] } };
      }
    }
    // 7. Moves left, once a move has been used: "Make your next move." (no button).
    if (may('movesLeft') && this._myMoves >= 1 && s.movesLeft >= 1) {
      const r = el1(root.querySelector('.ba-moves'));
      if (r) return { id: 'movesLeft', rows: [s.movesLeft === 1 ? t('tip_movesLeft1') : t('tip_movesLeft', { n: s.movesLeft }), NEXT], tg: prompt(r) };
    }
    // 8. Extra move, once it happened.
    if (may('extraMove') && this._sawExtra) {
      const r = el1(root.querySelector('.ba-moves'));
      if (r) return { id: 'extraMove', rows: [t('tip_extraMove1'), t('tip_extraMove2'), NEXT], tg: prompt(r) };
    }
    // 9. Berries, once collected.
    const berriesMatter = !me.mons.every((m) => m.evo);
    if (may('berries') && berriesMatter && me.berries > 0) {
      const r = el1(this.sideEl(ME) && this.sideEl(ME).querySelector('.ba-stat-berry'));
      if (r) return { id: 'berries', rows: [{ icon: `<span class="ba-coach-ico">${ICONS.berry}</span>`, text: t('tip_berries1', { n: me.berries, max: BERRIES_TO_EVOLVE }) }, t('tip_berries2', { max: BERRIES_TO_EVOLVE }), NEXT], tg: prompt(r) };
    }
    // 10. Evolve: tap the monster (the preview opens).
    if (may('doEvolve')) {
      const mi = E.evolveOptions(s)[0];
      const el = mi != null && this.monEl(ME, mi);
      if (el) return { id: 'doEvolve', rows: [t('tip_doEvolve', { name: nm(mi) })], tg: { tap: mi, parts: [{ el, point: true }] } };
    }
    // 11. A bomb the player set off.
    // v6+ bombs have no countdown (admin fix 2026-12-15): the "reaches 0" line is left out there.
    const noZero = (s.rv || 1) >= 6 && admFix();
    if (may('boom') && this._sawBoom) return { id: 'boom', rows: noZero ? [t('tip_boom1'), NEXT] : [t('tip_boom1'), t('tip_boom2'), NEXT], tg: prompt({ parts: [{ el: root.querySelector('.ba-board') }] }) };
    // The guided steps for later turns (one a turn).
    if (guidedTurn && may('doExtra') && !this._sawExtra && !s.extraUsed) {
      const mv = this.tipMove({ min: 4, longest: true });
      if (mv) return { id: 'doExtra', rows: [t('tip_doExtra')], tg: this.guideOf(mv) };
    }
    if (guidedTurn && may('doBerry') && berriesMatter && !me.berries) {
      const mv = this.tipMove({ kinds: ['berry'] });
      if (mv) return { id: 'doBerry', rows: [t('tip_doBerry')], tg: this.guideOf(mv) };
    }
    if (may('doBomb') && may('boom')) {
      const at = s.board.findIndex((x) => x && x.k === 'bomb');
      if (at >= 0) {
        const mv = guidedTurn ? this.tipMove({ nearBomb: true }) : null;
        if (mv) return { id: 'doBomb', rows: [t('tip_doBomb')], tg: this.guideOf(mv) };
        if (this._myTurns >= 2) {
          const r = Math.floor(at / E.COLS), c = at % E.COLS, row = [], col = [];
          for (let k = 0; k < E.COLS; k++) row.push(r * E.COLS + k);
          for (let k = 0; k < E.ROWS; k++) col.push(k * E.COLS + c);
          return { id: 'doBomb', rows: noZero ? [t('tip_bomb1')] : [t('tip_bomb1'), t('tip_boom2')], tg: { parts: [{ cells: row, line: true }, { cells: col, line: true }, { cells: [at], round: true, point: true }] } };
        }
      }
    }
    // 12. The arena button, from the 2nd turn.
    if (may('arena') && this._myTurns >= 2) {
      const r = el1(root.querySelector('.ba-stagebtn'));
      if (r) return { id: 'arena', rows: [t('tip_arena')], tg: r };
    }
    return null;
  }

  checkTips() {
    if (this._tip || !this.canInput()) return;
    const tip = this.nextTip();
    if (!tip) return;
    if (tip.tg.guide) this._guidedOn = this._myTurns;
    this.showTip(tip.id, tip.tg, tip.rows);
  }

  /** The other side's first turn: a small note at their name, no button, gone by itself in 2.5 s (Matt: it "made it hard
   *  to watch") or when the turn comes back. */
  theirTurnNote() {
    if (this.tipSeen('theirTurn') || this._tip) return;
    const side = this.sideEl(CPU);
    const el = side && (side.querySelector('.ba-name') || side);
    if (!el) return;
    this.showTip('theirTurn', { note: true, fade: 2500, parts: [{ el, point: true }] }, [this.link ? t('tip_theirTurn', { name: this.names[CPU] }) : t('tip_theirTurnCpu')]);
  }

  /** The player's first power, at the moment the bar is full and BEFORE the attack (Matt: "my guy already attacked before this
   *  popup came up"). Resolves on Next; never waits in a timed room. */
  powerPause(mi) {
    if (this.tipSeen('power') || this.timed) return Promise.resolve();
    const m = this.state.sides[ME].mons[mi];
    const el = this.monEl(ME, mi);
    if (!m || !el) return Promise.resolve();
    if (this._tip) this.hideTip(false);
    const name = monName(m.id, m.evo);
    const words = tileLines(specialOf(m.id, m.evo, this.state.rv || 1), this.state.rv || 1).join(', ');
    return new Promise((res) => {
      this.showTip('power', { parts: [{ el, point: true }] }, [t('tip_power1'), t('tip_power2', { name, what: words }), t('tip_power3')]);
      if (this._tip && this._tip.id === 'power') this._tip.onDone = res; else res();
    });
  }

  /** Put a tip up. A guided step (`tg.guide` / `tg.tap`), a prompt (`tg.prompt`) and a note (`tg.note`) have no button and never
   *  block the screen; the guided swap is enforced in trySwap, the guided tap in onMonTap. */
  showTip(id, tg, rows) {
    const battle = this.root.querySelector('.ba-battle');
    if (!battle) return;
    const act = !!(tg.guide || tg.tap != null || tg.note || tg.prompt);
    const block = !this.timed && !act;
    const ov = document.createElement('div');
    ov.className = 'ba-coach' + (block ? '' : ' is-free') + (tg.note ? ' is-note' : '');
    const rowHTML = (Array.isArray(rows) ? rows : [rows]).filter(Boolean).map((r) => (typeof r === 'string'
      ? `<p class="ba-coach-row">${escapeHTML(r)}</p>`
      : `<p class="ba-coach-row">${r.icon ? `<span class="ba-coach-icos">${r.icon}</span>` : ''}<span>${escapeHTML(r.text)}</span></p>`)).join('');
    ov.innerHTML = tg.parts.map((p) => `<div class="ba-coach-ring${p.round ? ' is-round' : p.cells ? ' is-box' : ''}${p.line ? ' is-line' : ''}"></div>`).join('')
      + (tg.guide ? `<svg class="ba-coach-swaparrow" aria-hidden="true"><defs><marker id="ba-cs-head" markerUnits="userSpaceOnUse" markerWidth="14" markerHeight="14" refX="7" refY="7" orient="auto-start-reverse"><path d="M0,0 L14,7 L0,14 z" fill="#fff" stroke="#15202e" stroke-width="1.5"/></marker></defs><line stroke="#15202e" stroke-width="10" stroke-linecap="round"/><line class="is-top" stroke="#fff" stroke-width="6" stroke-linecap="round" marker-start="url(#ba-cs-head)" marker-end="url(#ba-cs-head)"/></svg>` : '')
      + `<div class="ba-coach-bubble" role="dialog" aria-live="polite">${tg.parts.filter((p) => p.point).map(() => '<i class="ba-coach-arrow"></i>').join('')}${rowHTML}
        ${act ? '' : `<button type="button" class="ba-coach-ok" data-role="tip-ok">${escapeHTML(t('tip_ok'))}</button>`}</div>`;
    battle.appendChild(ov);
    this._tip = { id, tg, ov, block };
    this.placeTip();
    noteTipShown('battlearena', id);
    const ok = ov.querySelector('[data-role="tip-ok"]');
    if (ok) this.on(ok, 'click', (e) => { e.stopPropagation(); this.hideTip(true); this.checkTips(); });
    if (tg.fade) {
      const tp = this._tip, gen = this.gen;
      setTimeout(() => { if (gen === this.gen && this._tip === tp) { tp.ov.classList.add('is-fading'); setTimeout(() => { if (this._tip === tp) this.hideTip(true); }, 300); } }, tg.fade);
    }
  }

  /** One part's screen box: its element, or the union of its cells' tiles. */
  partRect(p) {
    if (p.el) return p.el.isConnected ? p.el.getBoundingClientRect() : null;
    let l = Infinity, tp = Infinity, r = -Infinity, b = -Infinity;
    for (const i of p.cells) {
      const tile = this.state.board[i];
      const el = tile && this.tiles.get(tile.id);
      if (!el) return null;
      const q = el.getBoundingClientRect();
      l = Math.min(l, q.left); tp = Math.min(tp, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom);
    }
    return { left: l, top: tp, right: r, bottom: b, width: r - l, height: b - tp };
  }

  /** Ring each part and place the bubble: tips on the board (tiles, the board) sit just ABOVE the board so it all stays
   *  visible (the outside review, 2026-11-16); others below their rings, or above when the rings sit low. */
  placeTip() {
    const tp = this._tip;
    if (!tp) return;
    const battle = this.root.querySelector('.ba-battle');
    const rects = battle ? tp.tg.parts.map((p) => this.partRect(p)) : [];
    if (!battle || !rects.length || rects.some((q) => !q)) { this.hideTip(false); return; }
    const b = battle.getBoundingClientRect();
    const rings = tp.ov.querySelectorAll('.ba-coach-ring'), bub = tp.ov.querySelector('.ba-coach-bubble');
    let top = Infinity, bottom = -Infinity;
    rects.forEach((r, k) => {
      const pad = tp.tg.parts[k].cells ? 2 : 6;
      Object.assign(rings[k].style, { left: (r.left - b.left - pad) + 'px', top: (r.top - b.top - pad) + 'px', width: (r.width + pad * 2) + 'px', height: (r.height + pad * 2) + 'px' });
      top = Math.min(top, r.top - pad); bottom = Math.max(bottom, r.bottom + pad);
    });
    const boardEl = this.root.querySelector('.ba-board');
    const onBoard = tp.tg.parts.some((p) => p.cells || p.el === boardEl);
    const pointed = rects.filter((r, k) => tp.tg.parts[k].point);
    const aim = pointed.length ? pointed : rects;
    const cx = aim.reduce((a, r) => a + r.left - b.left + r.width / 2, 0) / aim.length;
    const w = Math.min(tp.tg.note ? 260 : 370, b.width - 24);
    const left = Math.max(12, Math.min(b.width - w - 12, cx - w / 2));
    bub.style.width = w + 'px';
    bub.style.left = left + 'px';
    let below;
    if (onBoard && boardEl) { below = false; top = boardEl.getBoundingClientRect().top; }
    else below = (top + bottom) / 2 - b.top < b.height * 0.55;
    bub.classList.toggle('is-below', below);
    bub.classList.toggle('is-above', !below);
    if (below) { bub.style.top = (bottom - b.top + 14) + 'px'; bub.style.bottom = ''; }
    else { bub.style.bottom = (b.bottom - top + 14) + 'px'; bub.style.top = ''; }
    tp.ov.querySelectorAll('.ba-coach-arrow').forEach((a, k) => {
      const r = pointed[k];
      a.style.left = Math.max(18, Math.min(w - 18, r.left - b.left + r.width / 2 - left)) + 'px';
    });
    // The guided swap's two-way arrow, between the two tiles.
    const svg = tp.ov.querySelector('.ba-coach-swaparrow');
    if (svg && tp.tg.guide) {
      const rA = this.partRect({ cells: [tp.tg.guide.from] }), rB = this.partRect({ cells: [tp.tg.guide.into] });
      const ax = rA.left - b.left + rA.width / 2, ay = rA.top - b.top + rA.height / 2;
      const bx = rB.left - b.left + rB.width / 2, by = rB.top - b.top + rB.height / 2;
      const len = Math.hypot(bx - ax, by - ay) || 1, ux = (bx - ax) / len, uy = (by - ay) / len, cut = len * 0.2;
      for (const ln of svg.querySelectorAll('line')) {
        ln.setAttribute('x1', ax + ux * cut); ln.setAttribute('y1', ay + uy * cut);
        ln.setAttribute('x2', bx - ux * cut); ln.setAttribute('y2', by - uy * cut);
      }
    }
  }

  /** Is this swap the one a guided step asks for? (No step up = any swap.) */
  guideAllows(a, b) {
    const g = this._tip && this._tip.tg.guide;
    if (this._tip && this._tip.tg.tap != null) return false;        // "Tap X to evolve it" first
    return !g || (a === g.from && b === g.into) || (a === g.into && b === g.from);
  }

  /** `done` = the player saw it through (Got it, did the step, or their move in a live room): never shown again here. */
  hideTip(done) {
    const tp = this._tip;
    if (!tp) return;
    this._tip = null;
    tp.ov.remove();
    if (done) {
      this.tips()[tp.id] = 1;
      writeJSON(SETTINGS_KEY, this.settings);
      noteTipDone('battlearena', tp.id);
    }
    if (tp.onDone) { try { tp.onDone(); } catch { /* the awaited animation goes on */ } }
  }


  // --- the other person's moves (online) ----------------------------------------------------------
  /** One stored entry from the other phone: queued, then played exactly as the computer's moves
   *  are (the two tiles light up, then the same swap, glow, orbs, specials and banners). */
  remoteEntry(entry) {
    this.inbox.push(entry);
    if (this.screen === 'battle' && !this.busy) this.pumpRemote();
  }

  async pumpRemote() {
    const s = this.state;
    if (!s || this.screen !== 'battle' || this.busy || !this.inbox.length) return;
    const entry = this.inbox[0];
    if (entry.k === 'r') { this.inbox.shift(); this.forceEnd(1 - (entry.by === 'b' ? 1 : 0)); return; }
    if (s.winner != null) return;
    const mv = moveOf(entry);
    const flip = this.link && this.link.seat === 1;
    if (!mv || (flip ? 1 - mv.side : mv.side) !== CPU || s.turn !== CPU) {
      // Not theirs to play now: the two phones disagree. Start again from the stored match.
      console.error('[battle-arena] an online move arrived out of turn; reloading the match', entry);
      this.inbox = [];
      if (this.link) this.link.resync();
      return;
    }
    this.inbox.shift();
    const gen = this.gen;
    this.busy = true;
    if (mv.type === 'swap') {
      for (const i of [mv.a, mv.b]) { const el = this.tiles.get(this.state.board[i].id); if (el) el.classList.add('is-cpu'); }
      await this.sleep(REMOTE_SHOW_MS);
      if (gen !== this.gen) return;
      for (const el of this.tiles.values()) el.classList.remove('is-cpu');
    }
    const res = this.step({ ...mv, side: CPU });
    if (!res.ok) {
      console.error('[battle-arena] an online move did not replay; reloading the match', res.error, entry);
      this.busy = false;
      this.inbox = [];
      if (this.link) this.link.resync();
      return;
    }
    this.busy = false;
    if (mv.type === 'evolve') this.hideEvolve();
    await this.commit(res);
  }

  /** A match decided outside the board (a resignation): `canonWinner` in the stored frame. */
  forceEnd(canonWinner, why = 'resign') {
    if (!this.canon || this.canon.winner != null) return;
    // why 'timeout': 7 days on a turn in a challenge (js/challenge-life.js, 2026-10-29).
    this.canon = { ...this.canon, winner: canonWinner, resigned: 1 - canonWinner, ...(why === 'timeout' ? { timedOut: true } : {}) };
    this.state = this.view(this.canon);
    this.inbox = [];
    if (this.screen !== 'battle') return;
    this.busy = false;
    this.syncTiles();
    this.finish();
  }

  async cpuTurn() {
    const gen = this.gen;
    this.busy = true;
    // Hard thinks for real (~0.1 s on a laptop, more on an older phone): that time comes out of the pause, so every level
    // waits the same CPU_THINK_MS. A short wait first lets the screen paint the turn change before the thinking starts.
    await this.sleep(50);
    if (gen !== this.gen) return;
    const t0 = Date.now();
    const mv = chooseMove(this.state, this.diff, Math.random, { now: Date.now, until: t0 + HARD_BUDGET_MS });
    await this.sleep(Math.max(0, CPU_THINK_MS - 50 - (Date.now() - t0)));
    if (gen !== this.gen) return;
    if (!mv) { this.busy = false; return; }
    if (mv.type === 'swap') {
      for (const i of [mv.a, mv.b]) { const el = this.tiles.get(this.state.board[i].id); if (el) el.classList.add('is-cpu'); }
      await this.sleep(CPU_SHOW_MS);
      if (gen !== this.gen) return;
      for (const el of this.tiles.values()) el.classList.remove('is-cpu');
    }
    const res = E.apply(this.state, { ...mv, side: CPU });
    if (res.ok) res.lg = { ...mv, side: CPU };   // for the private play log (commit)
    if (!res.ok) { console.error('[battle-arena] computer move refused', res.error, mv); this.busy = false; return; }
    this.busy = false;
    await this.commit(res);
  }

  onMonTap(e) {
    const mon = e.target.closest('.ba-mon');
    if (!mon) return;
    const sd = Number(mon.dataset.side), mi = Number(mon.dataset.mon);
    const s = this.state;
    const m = s.sides[sd].mons[mi];
    if (this._tip && this._tip.tg.tap === mi && sd === ME) this.hideTip(true);   // the tutorial's "Tap X to evolve it", done
    if (sd === ME && s.turn === ME && !this.busy && E.evolveOptions(s).includes(mi)) {
      // A preview first (2026-11-14, Matt: "we need a way to see the options before someone can decide"): now vs evolved.
      this.showEvolve(mi);
      return;
    }
    if (this.busy) return;
    this.showCard(m.id, { evolved: m.evo, rv: s.rv || 1 });   // a match shows ITS numbers (rules version)
  }

  /** Evolve? The monster now and evolved, side by side, each with its power in the tile's words (what grows is lit), and
   *  Evolve (it costs a move). Shows THIS match's numbers (its rules version). X / outside = not now. */
  showEvolve(mi) {
    const s = this.state, rv = s.rv || 1, m = s.sides[ME].mons[mi], id = m.id;
    const now = tileLines(specialOf(id, false, rv), rv), next = tileLines(specialOf(id, true, rv), rv);
    const col = (evo, lines, other) => `
      <div class="ba-evc${evo ? ' is-evo' : ''}">
        <div class="ba-evc-art">${monsterSVG(id, evo)}</div>
        <b class="ba-evc-name">${escapeHTML(monName(id, evo))}</b>
        <span class="ba-evc-sp">${escapeHTML(t('sp_' + id + (evo ? '_evo' : '')))}</span>
        ${lines.map((l) => `<span class="ba-evc-fx${evo && !other.includes(l) ? ' is-up' : ''}">${escapeHTML(l)}</span>`).join('')}
      </div>`;
    const el = document.createElement('div');
    el.className = 'gh-overlay ba-overlay';
    el.innerHTML = `
      <div class="gh-modal ba-evocard" role="dialog" aria-modal="true" aria-label="${escapeHTML(t('evolve'))}" style="--ba-el:${ELEMENT_COLOR[BY_ID[id].el]}">
        <button type="button" class="gh-modal__close" data-role="close" aria-label="${t('close')}">&times;</button>
        <div class="ba-evc-row">${col(false, now, next)}<span class="ba-card-arrow" aria-hidden="true">${ICONS.arrow}</span>${col(true, next, now)}</div>
        <button type="button" class="ba-bigbtn" data-role="evolve">${ICONS.berry}<span>${escapeHTML(t('evolve'))}</span></button>
      </div>`;
    this.root.appendChild(el);
    for (const n of el.querySelectorAll('.ba-evc-name')) fitText(n, 19);
    const close = () => el.remove();
    this.on(el, 'click', (e) => { if (e.target === el) close(); });
    this.on(el.querySelector('[data-role="close"]'), 'click', close);
    this.on(el.querySelector('[data-role="evolve"]'), 'click', () => {
      close();
      const st = this.state;
      if (!st || st.turn !== ME || this.busy || !E.evolveOptions(st).includes(mi)) return;   // the moment passed (clock, a reload)
      const res = this.step({ type: 'evolve', mon: mi, side: ME });
      if (res.ok) { if (!this.link) this.pm = true; this.poke(); this.select(null); this.hideEvolve(); this.commit(res, true); }
    });
  }

  hideEvolve() { for (const p of this.root.querySelectorAll('.ba-evo-pill')) p.hidden = true; for (const m of this.root.querySelectorAll('.ba-mon')) m.classList.remove('is-evo-pick'); }

  // --- rules v6: decisions (2026-12-03) ----------------------------------------------------------------------------------
  /** The engine waits for this player: aim a board attack (a corner of the board), or give a bomb's pieces away. */
  askWait() {
    const s = this.state;
    if (!s || !s.wait || s.wait.side !== ME || this.screen !== 'battle' || this.busy) return;
    if (this.root.querySelector('.ba-aim, .ba-potcard')) return;
    if (s.wait.t === 'aim') this.showAim(s.wait.mon); else this.showPot(s.wait.n | 0);
  }

  /** Aim: the board split into four corners (quadrant-level aim, Matt: "don't allow exact aiming"); the exact spot inside
   *  the corner is the match's own dice. */
  showAim(mi) {
    const wrap = this.root.querySelector('.ba-boardwrap');
    const board = this.root.querySelector('.ba-board');
    if (!wrap || !board) return;
    const m = this.state.sides[ME].mons[mi];
    const el = document.createElement('div');
    el.className = 'ba-aim';
    el.style.setProperty('--ba-el', ELEMENT_COLOR[BY_ID[m.id].el] || '#ffce3a');
    el.innerHTML = `<b class="ba-aim-tag">${escapeHTML(t('aimHint'))}</b>` + [0, 1, 2, 3].map((q) => `<button type="button" class="ba-aim-q" data-q="${q}" aria-label="${escapeHTML(t('aim'))} ${q + 1}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M12 1v6M12 17v6M1 12h6M17 12h6" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></button>`).join('');
    board.appendChild(el);
    this.on(el, 'click', (e) => {
      const b = e.target.closest('.ba-aim-q');
      if (!b) return;
      const st = this.state;
      if (!st || !st.wait || st.wait.t !== 'aim' || this.busy) return;
      const res = this.step({ type: 'aim', q: Number(b.dataset.q), side: ME });
      if (!res.ok) return;
      el.remove();
      this.poke();
      this.commit(res, true);
    });
  }

  /** A bomb's pieces: all of them to one monster, or +2 berries. No X: the move waits for the answer. */
  showPot(n) {
    const sd = this.state.sides[ME];
    const el = document.createElement('div');
    // Admin fix (2026-12-15): the bomb-pieces card has no X (the move waits for the answer), so it is no back step: a back
    // step used to remove it and leave the match stuck. ‹ Hub / the phone's back leave the match as from any battle (saved;
    // the card comes back on resume).
    el.className = 'gh-overlay ba-overlay' + (admFix() ? ' ba-pot-ov' : '');
    const rv = this.state.rv || 1;
    const gets = (m) => (rv >= 7 ? Math.min(n, BY_ID[m.id].el === 'all' ? costOf(m.id, rv) * 2 : costOf(m.id, rv)) : n);
    const monBtn = (m, mi) => `<button type="button" class="ba-potbtn" data-to="${mi}" style="--ba-el:${ELEMENT_COLOR[BY_ID[m.id].el] || '#C9A2F0'}">
        <span class="ba-potbtn-art">${monsterSVG(m.id, m.evo)}</span><b>+${gets(m)}</b></button>`;
    el.innerHTML = `
      <div class="gh-modal ba-evocard ba-potcard" role="dialog" aria-modal="true" aria-label="${escapeHTML(t('potTitle', { n }))}">
        <div class="ba-pot-title">${gemSVG('bomb')}<b>${n}</b></div>
        <div class="ba-pot-row">${sd.mons.map(monBtn).join('')}
          <button type="button" class="ba-potbtn" data-to="b"><span class="ba-potbtn-art">${gemSVG('berry')}</span><b>${escapeHTML(t('potBerries'))}</b></button></div>
      </div>`;
    this.root.appendChild(el);
    this.on(el, 'click', (e) => {
      const b = e.target.closest('.ba-potbtn');
      if (!b) return;
      const st = this.state;
      if (!st || !st.wait || st.wait.t !== 'pick' || this.busy) return;
      const to = b.dataset.to === 'b' ? 'b' : Number(b.dataset.to);
      const res = this.step({ type: 'pick', to, side: ME });
      if (!res.ok) return;
      el.remove();
      this.poke();
      this.commit(res, true);
    });
  }

  /** The berry shop (v6): 2 berries = Shield 5 or Heal 5, no move spent. Opened from the player's berry count. */
  canShop() {
    const s = this.state;
    return !!s && (s.rv || 1) >= 6 && !this.link && s.turn === ME && s.winner == null && !s.wait && !this.busy && s.sides[ME].berries >= E.SHOP_COST;
  }
  showShop() {
    if (!this.canShop()) return;
    const el = document.createElement('div');
    el.className = 'gh-overlay ba-overlay';
    el.innerHTML = `
      <div class="gh-modal ba-evocard ba-potcard" role="dialog" aria-modal="true" aria-label="${escapeHTML(t('shopTitle'))}">
        <button type="button" class="gh-modal__close" data-role="close" aria-label="${t('close')}">&times;</button>
        <div class="ba-pot-title">${ICONS.berry}<b>${E.SHOP_COST}</b></div>
        <div class="ba-pot-row">
          <button type="button" class="ba-potbtn" data-item="shield"><span class="ba-potbtn-art">${ICONS.shield}</span><b>${escapeHTML(t('shopShield'))}</b></button>
          <button type="button" class="ba-potbtn" data-item="heal"><span class="ba-potbtn-art">${ICONS.heart}</span><b>${escapeHTML(t('shopHeal'))}</b></button>
        </div>
      </div>`;
    this.root.appendChild(el);
    const close = () => el.remove();
    this.on(el, 'click', (e) => {
      if (e.target === el || e.target.closest('[data-role="close"]')) { close(); return; }
      const b = e.target.closest('.ba-potbtn');
      if (!b || !this.canShop()) return;
      const res = this.step({ type: 'buy', item: b.dataset.item, side: ME });
      if (!res.ok) return;
      close();
      this.poke();
      this.commit(res, true);
    });
  }

  // --- the turn clock and the hint ----------------------------------------------------------------
  /** The move clock: 25 s a MOVE (reset after each), LIVE ONLINE MATCHES ONLY (Matt, 2026-10-24: never vs the
   *  computer). `this.timed` is false for every match today; when it is on, the clock runs only
   *  while the player can act and at 0 the turn passes. The same tick drives the idle hint. */
  startClock(gen) {
    let last = Date.now();
    const id = setInterval(() => {
      if (gen !== this.gen || this.disposed) { clearInterval(id); return; }
      const now = Date.now(), dt = (now - last) / 1000;
      last = now;
      const s = this.state;
      const clock = this.root.querySelector('.ba-clock');
      if (!s || !clock) return;
      const live = s.winner == null;
      const mine = live && s.turn === ME;
      // Live rooms show the clock on BOTH turns (the other person's runs here too, so it can be
      // seen ticking); only this phone's own clock ever passes a turn.
      clock.hidden = !this.timed || !live;
      if (!this.timed || !live) return;
      // A menu pauses the clock vs the computer only; online the other person is waiting.
      const paused = this.busy || (!this.link && !!this.root.querySelector('.gh-overlay'));
      if (!paused) this.timerLeft = Math.max(0, this.timerLeft - dt);
      const n = Math.ceil(this.timerLeft);
      const label = clock.querySelector('.ba-clock-n');
      if (label.textContent !== String(n)) label.textContent = String(n);
      clock.classList.toggle('is-low', n <= 5);
      clock.classList.toggle('is-them', !mine);
      if (mine && this.timerLeft <= 0 && !paused) {
        this.timerLeft = TURN_SECONDS;
        const res = this.step({ type: 'pass', side: ME });
        if (res.ok) { this.select(null); this.hideEvolve(); this.commit(res, true); }
        return;
      }
      // No idle hint: Matt turned it off (2026-10-24).
    }, 200);
    this._intervals = this._intervals || new Set();
    this._intervals.add(id);
  }

  // --- the HUD ------------------------------------------------------------------------------------
  syncAll() {
    const s = this.state;
    if (!s || this.screen !== 'battle') return;
    for (const sd of [0, 1]) {
      this.hpShown[sd] = s.sides[sd].hp;
      this.paintSide(sd);
      s.sides[sd].mons.forEach((_, mi) => this.paintMon(sd, mi));
      if (!this._inPlay) this.paintShield(sd);   // mid-move the story paints it (shield / damage events)
    }
    this.ui = { turn: s.turn, left: s.movesLeft };
    this.paintTurn();
    const opts = s.turn === ME ? E.evolveOptions(s) : [];
    s.sides[ME].mons.forEach((m, mi) => {
      const el = this.monEl(ME, mi);
      if (!el) return;
      const on = opts.includes(mi);
      el.querySelector('.ba-evo-pill').hidden = !on;
      el.classList.toggle('is-evo-pick', on);
    });
  }

  paintSide(sd, hpOverride) {
    const el = this.sideEl(sd);
    const side = this.state.sides[sd];
    if (!el) return;
    const hp = hpOverride != null ? hpOverride : side.hp;
    el.querySelector('.ba-hp-n').textContent = String(hp);
    el.classList.toggle('is-low', hp <= side.maxHp * 0.25);
    el.querySelector('.ba-stat-hp').setAttribute('aria-label', `${t('hp')} ${hp} / ${side.maxHp}`);
    const allEvo = side.mons.every((m) => m.evo) && (this.state.rv || 1) < 6;   // v6: berries also buy from the shop
    const b = el.querySelector('.ba-stat-berry');
    b.hidden = allEvo;
    b.classList.toggle('is-shop', sd === ME && this.canShop());
    const shopBtn = sd === ME && this.root.querySelector('.ba-shopbtn');
    if (shopBtn) { shopBtn.classList.toggle('is-on', this.canShop()); shopBtn.querySelector('.ba-shop-n').textContent = String(side.berries); }
    b.querySelector('.ba-berry-n').textContent = `${side.berries}/${BERRIES_TO_EVOLVE}`;
    b.setAttribute('aria-label', t('berries', { n: side.berries }));
    let badges = '';
    if (side.frozen || side.chill) badges += `<span class="ba-badge${side.chill ? ' is-chill' : ''}">${ICONS.snow}</span>`;
    if (side.curse && side.curse.left > 0) badges += `<span class="ba-badge">${ICONS.hex}<b>${side.curse.left}</b></span>`;
    el.querySelector('.ba-badges').innerHTML = badges;
  }

  /** The team's SHIELD as a bubble over each of its monsters, the number on it (2026-11-13, Matt: "It should have a
   *  little shield thing in front of both of my guys... the outside of a bubble with the # on it"). `n` follows the
   *  STORY (the shield / damage events) while a move plays out; syncAll paints the state's. Shapes, not hue alone:
   *  a ring and a shield icon with the number. Pops in, wobbles when it soaks a hit, bursts when it is gone. */
  paintShield(sd, n) {
    const side = this.state && this.state.sides[sd];
    const v = Math.max(0, n != null ? n : (side ? side.shield | 0 : 0));
    if (!this.shieldShown) this.shieldShown = [0, 0];
    const was = this.shieldShown[sd] | 0;
    this.shieldShown[sd] = v;
    const rm = reducedMotion();
    for (const mi of [0, 1]) {
      const el = this.monEl(sd, mi);
      const b = el && el.querySelector('.ba-shield');
      if (!b) continue;
      if (v > 0) {
        b.querySelector('i').textContent = String(v);
        if (b.hidden) {
          b.hidden = false;
          if (!rm) b.animate([{ transform: 'scale(.3)', opacity: 0 }, { transform: 'scale(1.08)', opacity: 1, offset: 0.6 }, { transform: 'scale(1)', opacity: 1 }], { duration: 420, easing: 'ease-out' });
        } else if (v < was && !rm) {
          b.animate([{ transform: 'scale(1)' }, { transform: 'scale(.9, 1.06)' }, { transform: 'scale(1.04, .95)' }, { transform: 'scale(1)' }], { duration: 380, easing: 'ease-out' });
        }
      } else if (!b.hidden) {
        if (rm || was === 0) { b.hidden = true; continue; }
        b.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(1.35)', opacity: 0 }], { duration: 320, easing: 'ease-out' })
          .finished.catch(() => {}).then(() => { if ((this.shieldShown || [])[sd] === 0) b.hidden = true; });
      }
    }
  }

  paintMon(sd, mi, energyOverride) {
    const el = this.monEl(sd, mi);
    const m = this.state.sides[sd].mons[mi];
    if (!el || !m) return;
    const bob = el.querySelector('.ba-mon-bob');
    if (bob.dataset.evo !== (m.evo ? '1' : '0')) { bob.innerHTML = monsterSVG(m.id, m.evo); bob.dataset.evo = m.evo ? '1' : '0'; }
    const cost = costOf(m.id, this.state.rv || 1);
    const e = energyOverride != null ? energyOverride : m.energy;
    if (admFix()) el.dataset.shownE = String(e);   // what the bar reads now (the special keeps showing it full, below)
    el.querySelector('.ba-bar-fill').style.transform = `scaleX(${Math.min(1, e / cost)})`;
    el.querySelector('.ba-bar-txt').textContent = e > cost ? `${cost}/${cost} +${e - cost}` : `${e}/${cost}`;   // v6: kept past full
    el.classList.toggle('is-full', e >= cost);
    el.setAttribute('aria-label', `${monName(m.id, m.evo)}, ${t('energy', { n: e, max: cost })}`);
  }

  /** The move hexes follow the STORY (this.ui, stepped by events as they play), never the final
   *  state, which is already a move ahead while the animation runs. */
  paintTurn() {
    const s = this.state;
    const ui = this.ui || { turn: s.turn, left: s.movesLeft };
    const box = this.root.querySelector('.ba-moves');
    if (!box) return;
    const over = s.winner != null && !this.busy;
    const n = over ? 0 : Math.max(MOVE_HEXES, ui.left);
    box.classList.toggle('is-cpu', ui.turn === CPU);
    box.innerHTML = Array.from({ length: n }, (_, i) => `<span class="ba-hex${i < ui.left ? ' is-on' : ''}"><svg viewBox="0 0 24 26" aria-hidden="true"><path d="M12 1.5 22.5 7.5v11L12 24.5 1.5 18.5v-11z"/></svg></span>`).join('');
    box.setAttribute('aria-label', t('movesLeft', { n: ui.left }));
    for (const sd of [0, 1]) {
      const el = this.sideEl(sd);
      if (el) el.classList.toggle('is-turn', !over && ui.turn === sd);
    }
    const yt = this.root.querySelector('.ba-yourturn');
    if (yt) yt.hidden = over || ui.turn !== ME;
    // As in the reference, the board dims while it is the other side's turn.
    const board = this.root.querySelector('.ba-board');
    if (board) board.classList.toggle('is-dim', !over && ui.turn !== ME);
  }

  /** The STAGE button: the arena's name and its rule (the reference's stage card). */
  /** v6+ bombs have no countdown: on admin devices (fix 2026-12-15) the stage's bomb pictures carry no number either. */
  calmBombs() { return !!(this.state && (this.state.rv || 1) >= 6) && admFix(); }

  showStage() {
    const el = document.createElement('div');
    el.className = 'gh-overlay ba-overlay';
    el.innerHTML = `
      <div class="gh-modal ba-stagecard" role="dialog" aria-modal="true" aria-label="${escapeHTML(t('stage_boiler'))}">
        <button type="button" class="gh-modal__close" data-role="close" aria-label="${t('close')}">&times;</button>
        <div class="ba-stage-hex">${gemSVG('bomb', this.calmBombs() ? null : 5)}</div>
        <b class="ba-stage-name">${escapeHTML(t('stage_boiler'))}</b>
        <div class="ba-help-row"><svg viewBox="0 0 160 64" class="ba-help-pic" aria-hidden="true">${HELP_PICS.helpBomb(this.calmBombs() ? null : 5)}</svg><span>${escapeHTML(t('stageBomb'))}</span></div>
        ${(this.state && (this.state.rv || 1) >= 6) ? "" : `<div class="ba-help-row"><svg viewBox="0 0 160 64" class="ba-help-pic" aria-hidden="true">${STAGE_ZERO()}</svg><span>${escapeHTML(t('stageZero'))}</span></div>`}
      </div>`;
    this.root.appendChild(el);
    const close = () => el.remove();
    this.on(el, 'click', (e) => { if (e.target === el) close(); });
    this.on(el.querySelector('[data-role="close"]'), 'click', close);
  }

  // --- effects ------------------------------------------------------------------------------------
  fxLayer() { return this.root.querySelector('.ba-fx'); }

  /** Centre of an element (or of a board cell) relative to the battle screen. */
  centre(el) {
    const host = this.root.querySelector('.ba-battle');
    if (!el || !host) return { x: 0, y: 0 };
    const a = el.getBoundingClientRect(), b = host.getBoundingClientRect();
    return { x: a.left - b.left + a.width / 2, y: a.top - b.top + a.height / 2 };
  }
  cellCentre(i) {
    const board = this.root.querySelector('.ba-board');
    const host = this.root.querySelector('.ba-battle');
    if (!board || !host) return { x: 0, y: 0 };
    const a = board.getBoundingClientRect(), b = host.getBoundingClientRect();
    return { x: a.left - b.left + (E.colOf(i) + 0.5) * this.cell, y: a.top - b.top + (E.rowOf(i) + 0.5) * this.cell };
  }

  fx(cls, html = '', at = null) {
    const layer = this.fxLayer();
    if (!layer) return null;
    const d = document.createElement('div');
    d.className = cls;
    d.innerHTML = html;
    if (at) { d.style.left = at.x + 'px'; d.style.top = at.y + 'px'; }
    layer.appendChild(d);
    return d;
  }

  /** Big outlined text that pops in and floats up (the reference's "-10 DMG", "EXTRA MOVE!"). */
  pop(at, html, cls = '', ms = 1100) {
    const d = this.fx('ba-pop ' + cls, html, at);
    if (!d) return;
    const rm = reducedMotion();
    d.animate(rm
      ? [{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }]
      : [{ transform: 'translate(-50%, -50%) scale(.3)', opacity: 0 }, { transform: 'translate(-50%, -50%) scale(1.18)', opacity: 1, offset: 0.14 },
        { transform: 'translate(-50%, -50%) scale(1)', opacity: 1, offset: 0.26 }, { transform: 'translate(-50%, -80%) scale(1)', opacity: 1, offset: 0.82 },
        { transform: 'translate(-50%, -100%) scale(.9)', opacity: 0 }],
    { duration: ms, easing: 'ease-out' }).finished.catch(() => {}).then(() => d.remove());
  }

  /** Little sparks flying out of a point. */
  burst(at, color, n = 7, spread = 34, size = 8) {
    if (reducedMotion()) return;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2 + Math.random() * 0.6;
      const r = spread * (0.6 + Math.random() * 0.6);
      const d = this.fx('ba-spark', '', at);
      if (!d) return;
      d.style.background = color;
      d.style.width = d.style.height = size + 'px';
      d.animate([{ transform: 'translate(-50%, -50%) scale(1)', opacity: 1 }, { transform: `translate(calc(-50% + ${Math.cos(a) * r}px), calc(-50% + ${Math.sin(a) * r}px)) scale(.2)`, opacity: 0 }],
        { duration: 420 + Math.random() * 160, easing: 'cubic-bezier(.2,.8,.3,1)' }).finished.catch(() => {}).then(() => d.remove());
    }
  }

  /** A glowing orb flying on a curve from `a` to `b`; resolves when it lands. */
  orb(a, b, color, delay = 0, ms = 520) {
    return new Promise((res) => {
      const d = this.fx('ba-orb', '', a);
      if (!d || reducedMotion()) { if (d) d.remove(); res(); return; }
      d.style.setProperty('--c', color);
      const mx = (a.x + b.x) / 2 + (a.x < b.x ? -40 : 40), my = Math.min(a.y, b.y) - 60;
      const frames = [];
      for (let k = 0; k <= 10; k++) {
        const u = k / 10;
        const x = (1 - u) * (1 - u) * a.x + 2 * (1 - u) * u * mx + u * u * b.x;
        const y = (1 - u) * (1 - u) * a.y + 2 * (1 - u) * u * my + u * u * b.y;
        frames.push({ transform: `translate(${x - a.x}px, ${y - a.y}px) translate(-50%, -50%) scale(${1 - u * 0.35})`, opacity: u > 0.92 ? 0.6 : 1 });
      }
      d.animate(frames, { duration: ms, delay, easing: 'ease-in', fill: 'backwards' }).finished.catch(() => {}).then(() => { d.remove(); res(); });
    });
  }

  shake(el, amp = 6, ms = 340) {
    if (!el || reducedMotion()) return;
    el.animate([{ transform: 'translate(0,0)' }, { transform: `translate(${-amp}px, ${amp / 3}px)` }, { transform: `translate(${amp}px, ${-amp / 3}px)` },
      { transform: `translate(${-amp / 2}px, 0)` }, { transform: 'translate(0,0)' }], { duration: ms, easing: 'ease-out' });
  }

  flash(el, color = '#fff') {
    if (!el || reducedMotion()) return;
    el.animate([{ filter: 'brightness(1)' }, { filter: `brightness(2.6) drop-shadow(0 0 10px ${color})` }, { filter: 'brightness(1)' }, { filter: 'brightness(2.2)' }, { filter: 'brightness(1)' }],
      { duration: 420, easing: 'linear' });
  }

  /** Count a team's HP number from what is shown to `to`. */
  tweenHP(sd, to) {
    const from = this.hpShown[sd];
    this.hpShown[sd] = to;
    if (from === to || reducedMotion()) { this.paintSide(sd, to); return; }
    const t0 = performance.now(), ms = 450;
    const step = (now) => {
      if (this.screen !== 'battle') return;
      const u = Math.min(1, (now - t0) / ms);
      this.paintSide(sd, Math.round(from + (to - from) * u));
      if (u < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /** "Boiler Room": the arena's name in a hexagon, as the reference's stage reveal. */
  /** The match's opening (2026-11-13, Matt: "it shows me everything, then says boiler room, then doors close then
   *  open. It's a weird order"): the steel doors are SHUT from the first frame (renderBattle puts them up), the stage's
   *  name is shown ON them, then they open on the arena. Reduced motion: the name alone, no doors. */
  async stageIntro() {
    const doors = this.root.querySelector('.ba-doors');
    const stageHTML = `<div class="ba-stage-hex">${gemSVG('bomb', this.calmBombs() ? null : 5)}</div><b class="ba-stage-name">${escapeHTML(t('stage_boiler'))}</b>`;
    if (!doors) {
      const d = this.fx('ba-stage', stageHTML);
      if (!d) return;
      await d.animate([{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: 1400 }).finished.catch(() => {});
      d.remove();
      return;
    }
    const d = document.createElement('div');
    d.className = 'ba-stage is-on-doors';
    d.innerHTML = stageHTML;
    doors.appendChild(d);
    const a = d.animate([{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'scale(1.06)', offset: 0.2 }, { opacity: 1, transform: 'scale(1)', offset: 0.34 },
      { opacity: 1, transform: 'scale(1)', offset: 0.84 }, { opacity: 0, transform: 'scale(1.1)' }], { duration: 1500, easing: 'ease-out' });
    await a.finished.catch(() => {});
    d.remove();
    const [l, r] = doors.querySelectorAll('.ba-door');
    this.shake(doors, 4, 200);
    await this.sleep(220);
    await Promise.all([
      l.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-100%)' }], { duration: 420, easing: 'ease-out', fill: 'forwards' }).finished,
      r.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(100%)' }], { duration: 420, easing: 'ease-out', fill: 'forwards' }).finished,
    ]).catch(() => {});
    doors.remove();
  }

  /** "<name>'s turn." on a white strip that slides across the stage. */
  async turnBanner(sd) {
    const scene = this.root.querySelector('.ba-boardwrap');
    const d = this.fx('ba-tbanner' + (sd === ME ? ' is-me' : ''), `<span class="ba-tbanner-av">${escapeHTML(this.avatars[sd])}</span><b>${escapeHTML(t('turnOf', { name: this.names[sd] }))}</b>`);
    if (!d || !scene) return;
    d.style.top = (this.centre(scene).y - scene.offsetHeight / 2 - 6) + 'px';
    fitText(d.querySelector('b'), 22);
    const rm = reducedMotion();
    const a = d.animate(rm
      ? [{ opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }]
      : [{ transform: 'translate(100%, -50%)' }, { transform: 'translate(0, -50%)', offset: 0.2 }, { transform: 'translate(0, -50%)', offset: 0.8 }, { transform: 'translate(-100%, -50%)' }],
    { duration: TURN_BANNER_MS, easing: 'cubic-bezier(.2,.8,.3,1)' });
    await a.finished.catch(() => {});
    d.remove();
  }

  /** The special's banner: a white slab across the stage, the monster big at its edge, the move's
   *  name in its element's colour, speed lines behind; the monster lunges as it ends. */
  async specialBanner(sd, mi, id, evo) {
    const field = this.root.querySelector('.ba-boardwrap');
    const el = BY_ID[id].el;
    const color = el === 'all' ? '#9b6fe0' : ELEMENT_COLOR[el];
    const d = this.fx('ba-sbanner' + (sd === ME ? ' is-me' : ''), `<div class="ba-sbanner-lines"></div><div class="ba-sbanner-slab"><b class="ba-sbanner-name">${escapeHTML(t('sp_' + id + (evo ? '_evo' : '')))}</b></div><div class="ba-sbanner-art">${monsterSVG(id, evo)}</div>`);
    if (!d || !field) return;
    d.style.setProperty('--c', color);
    d.style.top = (this.centre(field).y - field.offsetHeight / 2 - 10) + 'px';
    fitText(d.querySelector('.ba-sbanner-name'), 30);
    const dim = this.fx('ba-dim');
    const rm = reducedMotion();
    const from = sd === ME ? '100%' : '-100%', to = sd === ME ? '-100%' : '100%';
    dim && dim.animate([{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.88 }, { opacity: 0 }], { duration: SPECIAL_MS, fill: 'forwards' });
    const a = d.animate(rm
      ? [{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }]
      : [{ transform: `translate(${from}, -50%)` }, { transform: 'translate(0, -50%)', offset: 0.16 }, { transform: 'translate(0, -50%)', offset: 0.84 }, { transform: `translate(${to}, -50%)` }],
    { duration: SPECIAL_MS, easing: 'cubic-bezier(.2,.8,.3,1)' });
    await a.finished.catch(() => {});
    d.remove();
    if (dim) dim.remove();
    const mon = this.monEl(sd, mi);
    if (mon && !rm) {
      mon.querySelector('.ba-mon-art').animate([{ transform: 'translate(0,0) scale(1)' }, { transform: `translate(${sd === ME ? -26 : 26}px, -6px) scale(1.15)`, offset: 0.45 }, { transform: 'translate(0,0) scale(1)' }],
        { duration: 380, easing: 'ease-out' });
      await this.sleep(170);
    }
  }

  /** The middle of a team's two monsters (where a hit lands). */
  teamCentre(sd) {
    const a = this.centre(this.monEl(sd, 0) && this.monEl(sd, 0).querySelector('.ba-mon-art'));
    const b = this.centre(this.monEl(sd, 1) && this.monEl(sd, 1).querySelector('.ba-mon-art'));
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }
  teamArts(sd) { return [0, 1].map((mi) => this.monEl(sd, mi)).filter(Boolean).map((m) => m.querySelector('.ba-mon-art')); }
  hpAt(sd) { const el = this.sideEl(sd); return this.centre(el && el.querySelector('.ba-stat-hp')); }

  /** A row/column blast on the board from a bomb. */
  blast(at, boom) {
    const p = this.cellCentre(at);
    const board = this.root.querySelector('.ba-board');
    const c = this.cell;
    if (board) {
      for (const [cls, style] of [['is-row', { top: E.rowOf(at) * c + 'px', height: c + 'px' }], ['is-col', { left: E.colOf(at) * c + 'px', width: c + 'px' }]]) {
        const d = document.createElement('div');
        d.className = 'ba-beam ' + cls;
        Object.assign(d.style, style);
        board.appendChild(d);
        d.animate([{ opacity: 0, transform: cls === 'is-row' ? 'scaleX(.1)' : 'scaleY(.1)' }, { opacity: 1, transform: 'scale(1)', offset: 0.3 }, { opacity: 0, transform: 'scale(1)' }],
          { duration: 480, easing: 'ease-out' }).finished.catch(() => {}).then(() => d.remove());
      }
    }
    this.burst(p, '#ffb02e', 14, 70, 11);
    this.burst(p, '#ff5a1f', 8, 40, 9);
    this.shake(this.root.querySelector('.ba-boardwrap'), boom ? 9 : 6, 380);
  }

  // --- the story of a move ----------------------------------------------------------------------
  async play(events, gen) {
    this._inPlay = true;
    try { return await this.playEvents(events, gen); } finally { this._inPlay = false; }
  }
  async playEvents(events, gen) {
    const rm = reducedMotion();
    let extra = false;
    let landed = Promise.resolve();      // the orbs of the last clear; a special waits for them
    for (let k = 0; k < events.length; k++) {
      if (gen !== this.gen) return;
      const e = events[k];
      switch (e.t) {
        case 'swap': {
          if (this.ui) this.ui.left = Math.max(0, this.ui.left - 1);
          const [idA, idB] = e.ids;           // idA now sits at b, idB at a
          const ea = this.tiles.get(idA), eb = this.tiles.get(idB);
          for (const [el, from, to] of [[ea, e.a, e.b], [eb, e.b, e.a]]) {
            if (!el) continue;
            el.style.transform = this.xy(to);
            el.animate([{ transform: this.xy(from) }, { transform: this.xy(to) }], { duration: SWAP_MS, easing: 'ease-in-out' });
          }
          this.paintTurn();
          await this.sleep(SWAP_MS + 30);
          break;
        }
        case 'extra':
          extra = true;
          if (e.side === ME) this._sawExtra = true;   // the first-match tutorial's "extra" tip
          if (this.ui) this.ui.left += 1;
          break;
        case 'bomb':
          if (this._playingMine && !e.boom) this._sawBoom = true;   // the tutorial: the player's own match set it off
          this.blast(e.at, e.boom);
          await this.sleep(rm ? 120 : 300);
          break;
        case 'rows': {
          const board = this.root.querySelector('.ba-board');
          for (const r of e.rows) {
            const d = document.createElement('div');
            d.className = 'ba-beam is-row is-fire';
            d.style.top = r * this.cell + 'px';
            d.style.height = this.cell + 'px';
            board.appendChild(d);
            d.animate([{ opacity: 0, transform: 'scaleX(.1)' }, { opacity: 1, transform: 'scaleX(1)', offset: 0.3 }, { opacity: 0 }], { duration: 520 }).finished.catch(() => {}).then(() => d.remove());
            for (let c = 0; c < E.COLS; c++) this.burst(this.cellCentre(E.idx(r, c)), '#ff7a2a', 4, 26, 7);
          }
          await this.sleep(320);
          break;
        }
        case 'cols': case 'block': {
          const board = this.root.querySelector('.ba-board');
          const cells = e.t === 'block' ? e.cells : e.cols.flatMap((c) => Array.from({ length: E.ROWS }, (_, r) => E.idx(r, c)));
          if (e.t === 'cols' && board) {
            for (const c of e.cols) {
              const d = document.createElement('div');
              d.className = 'ba-beam is-col is-fire';
              d.style.left = c * this.cell + 'px';
              d.style.width = this.cell + 'px';
              board.appendChild(d);
              d.animate([{ opacity: 0, transform: 'scaleY(.1)' }, { opacity: 1, transform: 'scaleY(1)', offset: 0.3 }, { opacity: 0 }], { duration: 520 }).finished.catch(() => {}).then(() => d.remove());
            }
          }
          for (const i of cells) this.burst(this.cellCentre(i), e.t === 'block' ? '#ffe070' : '#ff7a2a', 4, 26, 7);
          if (e.t === 'block') this.shake(this.root.querySelector('.ba-boardwrap'), 5, 300);
          await this.sleep(rm ? 120 : 320);
          break;
        }
        case 'clear': {
          // What this clear gave: the charges and berries ride along with it.
          const gains = [];
          while (k + 1 < events.length && ['energy', 'berry'].includes(events[k + 1].t)) gains.push(events[++k]);
          const cells = e.cells.map((i, n) => ({ i, id: e.ids[n], el: this.tiles.get(e.ids[n]) })).filter((c) => c.el);
          for (const c of cells) { c.k = c.el.dataset.k; c.at = this.cellCentre(c.i); }
          // 1. glow
          for (const c of cells) c.el.classList.add('is-glow');
          if (extra) {
            // As in the reference: "EXTRA MOVE!" shows while the matched tiles still glow.
            extra = false;
            const board = this.root.querySelector('.ba-board');
            this.pop(this.centre(board), escapeHTML(t('extraMove')), 'is-extra', 1300);
            this.paintTurn();
            const box = this.root.querySelector('.ba-moves');
            if (box && !rm) box.animate([{ transform: 'scale(1)', filter: 'brightness(1)' }, { transform: 'scale(1.35)', filter: 'brightness(2)' }, { transform: 'scale(1)', filter: 'brightness(1)' }], { duration: 520 });
          }
          await this.sleep(rm ? 60 : GLOW_MS + 120);
          if (gen !== this.gen) return;
          // 2. burst
          for (const c of cells) {
            this.tiles.delete(c.id);
            const base = c.el.style.transform;
            c.el.animate(rm ? [{ opacity: 1 }, { opacity: 0 }] : [{ transform: base + ' scale(1.15)', opacity: 1 }, { transform: base + ' scale(.1)', opacity: 0 }],
              { duration: POP_MS, easing: 'ease-in', fill: 'forwards' }).finished.catch(() => {}).then(() => c.el.remove());
            if (c.k !== 'bomb') this.burst(c.at, c.k === 'berry' ? '#e0405e' : ELEMENT_COLOR[c.k], 5, 26, 7);
          }
          // 3. orbs to whoever they charge
          const flights = [];
          for (const g of gains) {
            if (g.t === 'energy') {
              const mon = this.monEl(g.side, g.mon);
              const from = cells.filter((c) => g.k === 'all' ? E.isGem({ k: c.k }) : c.k === g.k).slice(0, 7);
              const to = this.centre(mon && mon.querySelector('.ba-bar'));
              const color = g.k === 'all' ? '#ffffff' : ELEMENT_COLOR[g.k];
              const all = from.map((c, n) => this.orb(c.at, to, color, n * 45));
              flights.push(Promise.all(all).then(() => {
                if (gen !== this.gen) return;
                this.paintMon(g.side, g.mon, g.energy);
                if (mon && !rm) mon.querySelector('.ba-bar').animate([{ transform: 'scale(1)' }, { transform: 'scale(1.18)' }, { transform: 'scale(1)' }], { duration: 300 });
                const art = mon && mon.querySelector('.ba-mon-art');
                this.pop({ x: this.centre(art).x, y: this.centre(art).y - this.artSize() * 0.45 }, `<b>${g.n}</b>${elementBadge(g.k)}`, 'is-count', 1000);
              }));
            } else if (g.t === 'berry') {
              const stat = this.sideEl(g.side) && this.sideEl(g.side).querySelector('.ba-stat-berry');
              const to = this.centre(stat);
              const from = cells.filter((c) => c.k === 'berry').slice(0, 7);
              flights.push(Promise.all(from.map((c, n) => this.orb(c.at, to, '#e0405e', n * 45))).then(() => {
                if (gen !== this.gen) return;
                if (stat) stat.querySelector('.ba-berry-n').textContent = `${g.berries}/${BERRIES_TO_EVOLVE}`;
                if (stat && !rm) stat.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.35)' }, { transform: 'scale(1)' }], { duration: 320 });
                this.pop({ x: to.x, y: to.y + 26 }, `<b>+${g.n}</b>${ICONS.berry}`, 'is-count is-berry', 1000);
              }));
            }
          }
          landed = Promise.all(flights);
          await this.sleep(rm ? 80 : POP_MS);
          break;
        }
        case 'fall': {
          const host = this.root.querySelector('.ba-board');
          let longest = 0;
          for (const m of e.moves) {
            const el = this.tiles.get(m.id);
            if (!el) continue;
            const rows = E.rowOf(m.to) - E.rowOf(m.from);
            const ms = FALL_BASE_MS + rows * FALL_ROW_MS;
            longest = Math.max(longest, ms);
            el.style.transform = this.xy(m.to);
            el.animate([{ transform: this.xy(m.from) }, { transform: this.xy(m.to) }], { duration: ms, easing: 'cubic-bezier(.45,0,.6,1.35)' });
          }
          for (const sp of e.spawns) {
            const el = this.makeTile(sp);
            el.style.transform = this.xy(sp.to);
            host.appendChild(el);
            this.tiles.set(sp.id, el);
            const rows = E.rowOf(sp.to) - sp.fromRow;
            const ms = FALL_BASE_MS + rows * FALL_ROW_MS;
            longest = Math.max(longest, ms);
            const from = `translate(${E.colOf(sp.to) * this.cell}px, ${sp.fromRow * this.cell}px)`;
            el.animate([{ transform: from, opacity: 0 }, { transform: from, opacity: 1, offset: 0.05 }, { transform: this.xy(sp.to), opacity: 1 }], { duration: ms, easing: 'cubic-bezier(.45,0,.6,1.35)' });
          }
          await this.sleep(longest + 40);
          break;
        }
        case 'energy': {
          // A charge that did not come from a clear (Chain Bolt's gift to the partner).
          const mon = this.monEl(e.side, e.mon);
          this.paintMon(e.side, e.mon, e.energy);
          const art = mon && mon.querySelector('.ba-mon-art');
          this.pop({ x: this.centre(art).x, y: this.centre(art).y - this.artSize() * 0.45 }, `<b>+${e.n}</b>${elementBadge(e.k)}`, 'is-count', 1000);
          await this.sleep(300);
          break;
        }
        case 'berry': {
          const stat = this.sideEl(e.side) && this.sideEl(e.side).querySelector('.ba-stat-berry');
          if (stat) stat.querySelector('.ba-berry-n').textContent = `${e.berries}/${BERRIES_TO_EVOLVE}`;
          break;
        }
        case 'special': {
          if (e.side === ME && this._sawPower == null) this._sawPower = e.mon;   // the tutorial's "power" tip
          await landed;
          if (gen !== this.gen) return;
          // Admin fix (2026-12-15): the bar used to be painted from the state AFTER the special (0/5, or v6's leftover) just
          // as "Full bar!" and the banner showed; it now stays as full as it read until the attack spends it.
          const shownE = (() => { const el = this.monEl(e.side, e.mon); const m = this.state.sides[e.side].mons[e.mon]; const n = el ? Number(el.dataset.shownE) : NaN; return admFix() && m && Number.isFinite(n) ? Math.max(n, costOf(m.id, this.state.rv || 1)) : null; })();
          this.paintMon(e.side, e.mon, shownE);
          const mon = this.monEl(e.side, e.mon);
          if (mon) mon.classList.add('is-full');
          if (e.side === ME) { await this.powerPause(e.mon); if (gen !== this.gen) return; }   // the tutorial: before the attack
          await this.specialBanner(e.side, e.mon, e.id, e.evo);
          if (gen !== this.gen) return;
          this.paintMon(e.side, e.mon, shownE != null ? Math.max(0, shownE - costOf(this.state.sides[e.side].mons[e.mon].id, this.state.rv || 1)) : 0);
          // The monster's OWN attack (attacks.js); the damage, heal, shield that follow land on its impact.
          await playAttack(this, e.side, e.mon, e.id, e.evo);
          if (gen !== this.gen) return;
          break;
        }
        case 'damage': {
          const sd = e.side;
          if (e.cause === 'curse') {
            this.burst(this.teamCentre(sd), '#9b6fe0', 12, 60, 9);
          }
          for (const a of this.teamArts(sd)) { this.flash(a, '#fff'); this.shake(a, 8, 380); }
          this.shake(this.root.querySelector('.ba-scene'), 4, 300);
          if (e.absorbed) this.pop({ x: this.hpAt(sd).x, y: this.hpAt(sd).y + 34 }, `${ICONS.shield}<b>-${e.absorbed}</b>`, 'is-shield', 1100);
          if (e.absorbed || e.shield != null) this.paintShield(sd, e.shield);
          if (e.n) this.pop({ x: this.hpAt(sd).x, y: this.hpAt(sd).y + (e.absorbed ? 62 : 38) }, `<b>-${e.n}</b><small>${escapeHTML(t('dmg'))}</small>`, 'is-dmg', 1300);
          this.tweenHP(sd, e.hp);
          this.paintSide(sd, e.hp);
          await this.sleep(rm ? 250 : 620);
          break;
        }
        case 'heal': {
          const sd = e.side;
          if (!rm) for (const a of this.teamArts(sd)) { const p = this.centre(a); for (let n = 0; n < 6; n++) this.healSpark(p, n); }
          const at = this.hpAt(sd);
          if (e.blocked) this.pop({ x: at.x, y: at.y + 38 }, escapeHTML(t('noHeal')), 'is-note', 1200);
          else {
            if (e.n) this.pop({ x: at.x, y: at.y + 38 }, `<b>+${e.n}</b><small>${escapeHTML(t('healTxt'))}</small>`, 'is-heal', 1300);
            if (e.capped) this.later(() => this.pop({ x: at.x, y: at.y + (e.n ? 66 : 38) }, escapeHTML(t('maxHp')), 'is-max', 1200), e.n ? 260 : 0);
            this.tweenHP(sd, e.hp);
          }
          await this.sleep(rm ? 250 : 620);
          break;
        }
        case 'shield': {
          for (const a of this.teamArts(e.side)) {
            const b = this.fx('ba-bubble', '', this.centre(a));
            if (b) b.animate([{ transform: 'translate(-50%, -50%) scale(.3)', opacity: 0 }, { transform: 'translate(-50%, -50%) scale(1.1)', opacity: 1, offset: 0.4 }, { transform: 'translate(-50%, -50%) scale(1)', opacity: 0 }],
              { duration: 800, easing: 'ease-out' }).finished.catch(() => {}).then(() => b.remove());
          }
          this.pop({ x: this.hpAt(e.side).x, y: this.hpAt(e.side).y + 38 }, `${ICONS.shield}<b>+${e.n}</b>`, 'is-shield', 1200);
          this.paintShield(e.side, e.shield);
          await this.sleep(rm ? 200 : 520);
          break;
        }
        case 'drain': {
          const mon = this.monEl(e.side, e.mon);
          if (e.n) {
            const art = mon && mon.querySelector('.ba-mon-art');
            this.burst(this.centre(mon && mon.querySelector('.ba-bar')), '#9b6fe0', 8, 34, 8);
            this.pop({ x: this.centre(art).x, y: this.centre(art).y - this.artSize() * 0.45 }, `<b>-${e.n}</b>${elementBadge(BY_ID[this.state.sides[e.side].mons[e.mon].id].el)}`, 'is-count is-drain', 1000);
          }
          this.paintMon(e.side, e.mon, e.energy);
          await this.sleep(rm ? 120 : 260);
          break;
        }
        case 'freeze': {
          for (const a of this.teamArts(e.side)) {
            a.classList.add('is-frozen');
            this.burst(this.centre(a), '#bfe6ff', 10, 50, 8);
          }
          this.later(() => { for (const a of this.root.querySelectorAll('.ba-mon-art.is-frozen')) a.classList.remove('is-frozen'); }, 1400);
          this.paintSide(e.side);
          await this.sleep(rm ? 200 : 520);
          break;
        }
        case 'chill':
          for (const a of this.teamArts(e.side)) this.burst(this.centre(a), '#bfe6ff', 10, 46, 8);
          this.paintSide(e.side);
          await this.sleep(rm ? 120 : 420);
          break;
        case 'chilled': {
          const a = this.teamArts(e.side)[0];
          if (a) this.pop(this.centre(a), escapeHTML(t('chilled')), '', 1100);
          this.paintSide(e.side);
          await this.sleep(rm ? 120 : 380);
          break;
        }
        case 'buy':
          this.paintSide(e.side);
          break;
        case 'curse':
          for (const a of this.teamArts(e.side)) this.burst(this.centre(a), '#9b6fe0', 10, 46, 8);
          this.paintSide(e.side);
          await this.sleep(rm ? 120 : 380);
          break;
        case 'curseTick':
          this.paintSide(e.side);
          break;
        case 'convert': {
          for (const i of e.cells) {
            const tile = e.board[i];
            const el = this.tiles.get(tile.id);
            if (!el) continue;
            this.setTileArt(el, tile);
            this.burst(this.cellCentre(i), ELEMENT_COLOR[e.k] || ELEMENT_COLOR.leaf, 5, 24, 7);
            if (!rm) el.animate([{ transform: this.xy(i) + ' scale(0.3)' }, { transform: this.xy(i) + ' scale(1.2)', offset: 0.6 }, { transform: this.xy(i) }], { duration: 360, easing: 'ease-out' });
          }
          await this.sleep(380);
          break;
        }
        case 'evolveReady':
          await landed;
          this.syncAll();
          break;
        case 'evolve': {
          await landed;
          if (gen !== this.gen) return;
          this.hideEvolve();
          await evolveScene(this, e.side, e.mon, e.id, t('evoName', { b: monName(e.id, true) }));
          if (gen !== this.gen) return;
          this.paintMon(e.side, e.mon);
          const sd = this.sideEl(e.side);
          if (sd) sd.querySelector('.ba-berry-n').textContent = `0/${BERRIES_TO_EVOLVE}`;
          this.paintSide(e.side, e.hp);
          await this.sleep(rm ? 200 : 450);
          break;
        }
        case 'tick': {
          await landed;
          for (const b of e.bombs) {
            const el = this.tiles.get(b.id);
            if (!el) continue;
            this.setTileArt(el, { k: 'bomb', n: Math.max(0, b.n) });
            if (!rm) el.animate([{ transform: this.xy(b.at) + ' scale(1)' }, { transform: this.xy(b.at) + ' scale(1.3)' }, { transform: this.xy(b.at) + ' scale(1)' }], { duration: 320 });
          }
          await this.sleep(rm ? 80 : 260);
          break;
        }
        case 'pass':
          this.shake(this.root.querySelector('.ba-clock'), 5, 400);
          await this.sleep(300);
          break;
        case 'turn': {
          await landed;
          if (gen !== this.gen) return;
          this.ui = { turn: e.side, left: e.moves };
          this.paintTurn();
          for (const sd of [0, 1]) this.paintSide(sd, this.hpShown[sd]);
          await this.turnBanner(e.side);
          if (e.frozen) {
            for (const a of this.teamArts(e.side)) { a.classList.add('is-frozen'); this.later(() => a.classList.remove('is-frozen'), 1200); }
            await this.sleep(500);
          }
          this.timerLeft = TURN_SECONDS;
          break;
        }
        case 'suddenDeath': {
          const field = this.root.querySelector('.ba-field');
          this.pop(this.centre(field), escapeHTML(t('suddenDeath')), 'is-extra', 1500);
          await this.sleep(900);
          break;
        }
        case 'shuffle': {
          const board = this.root.querySelector('.ba-board');
          if (board && !rm) await board.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0.1, transform: 'scale(.94)' }], { duration: 220 }).finished.catch(() => {});
          this.syncTiles(e.board);
          if (board && !rm) board.animate([{ opacity: 0.1, transform: 'scale(.94)' }, { opacity: 1, transform: 'scale(1)' }], { duration: 240 });
          await this.sleep(240);
          break;
        }
        default:
          break;
      }
    }
    await landed;
  }

  artSize() {
    const b = this.root.querySelector('.ba-battle');
    return b ? parseFloat(getComputedStyle(b).getPropertyValue('--ba-art')) || 100 : 100;
  }

  healSpark(p, n) {
    const d = this.fx('ba-healspark', '+', { x: p.x + (Math.random() - 0.5) * 70, y: p.y + 10 + Math.random() * 20 });
    if (!d) return;
    d.animate([{ transform: 'translate(-50%, 0) scale(.5)', opacity: 0 }, { transform: 'translate(-50%, -20px) scale(1)', opacity: 1, offset: 0.3 }, { transform: 'translate(-50%, -70px) scale(.8)', opacity: 0 }],
      { duration: 900, delay: n * 70, easing: 'ease-out', fill: 'backwards' }).finished.catch(() => {}).then(() => d.remove());
  }

  // --- the end ----------------------------------------------------------------------------------
  finish() {
    const s = this.state;
    this.recordOutcome();
    this.syncAll();
    // The losers faint; then the result.
    for (const a of this.teamArts(1 - s.winner)) {
      if (!reducedMotion()) a.animate([{ transform: 'translateY(0) rotate(0)', opacity: 1 }, { transform: 'translateY(20px) rotate(-12deg)', opacity: 0.35 }], { duration: 700, easing: 'ease-in', fill: 'forwards' });
    }
    this.later(() => this.showResult(), 1000);
  }

  /** Record a DECIDED match, once (`recorded`). Called by `finish()` and by every way out of the
   *  battle screen (the menu's New match / Home, destroy): the winning move's animation runs with
   *  the winner already decided, and leaving during it used to drop the result (2026-11-13). */
  recordOutcome() {
    const s = this.state;
    if (!s || s.winner == null || this.recorded) return;
    // Unlocks before this result is recorded: a win that crosses a threshold gets a reveal.
    this.unlockedBefore = unlockedIds(totalWins());
    if (this.link) {
      // ONLINE: the link records it ('mp' bucket, once per match through its own ledger; a live
      // room also writes head-to-head). Never the computer's save slot or who-opens-next.
      this.recorded = true;
      try { logPlayData('battlearena', 'match', this._playLog('over'), { mode: () => onlineMode(this.canon, this.link.seat, this.link.kind), diff: 'mp', key: String(this.link.id || (this.link.room && this.link.room.code) || '') }); } catch { /* never block the result */ }
      try { this.link.finish(this.canon, s.winner === ME); } catch (err) { console.error('[battle-arena] online record failed', err); }
    }
    if (!this.recorded) {
      this.recorded = true;
      // ONCE per match: every write in the shared store is additive, so a second call inflates.
      try {
        const st = withMode(() => (modeOf(s)), this.diff, () => recordResult('battlearena', this.diff, s.winner === ME), () => ({ detail: () => matchDetail(s, ME), log: () => this._playLog('over') }));
        if (!st) console.warn('[battle-arena] result not recorded (rate gate or store refused it)');
      } catch (err) { console.error('[battle-arena] record failed', err); }
      this.clearSave();
      this.settings.nextFirst = this.settings.nextFirst === 1 ? 0 : 1;
      writeJSON(SETTINGS_KEY, this.settings);
    }
  }

  /** The reference's ending, on the stage: the winners in the middle under a big VICTORY (or DEFEAT),
   *  a white strip "<name> wins!", and a panel with the losers' monsters in tears. X closes it. */
  showResult() {
    const s = this.state;
    if (!s || s.winner == null || this.root.querySelector('.ba-result')) return;
    const w = s.winner, l = 1 - w;
    const title = t('teamWins', { name: this.names[w] });
    const el = document.createElement('div');
    el.className = 'ba-result-ov';
    el.innerHTML = `
      <div class="ba-result${w === ME ? ' is-win' : ''}" role="dialog" aria-modal="true" aria-label="${escapeHTML(title)}">
        <button type="button" class="gh-modal__close ba-result-x" data-role="close" aria-label="${t('close')}">&times;</button>
        <div class="ba-result-stage">
          <div class="ba-result-art">${s.sides[w].mons.map((m, i) => `<div class="ba-result-mon${w === ME ? ' ba-face-left' : ''}" style="animation-delay:${i * -0.6}s"><span class="ba-result-emo">${i ? '😊' : '🎉'}</span>${monsterSVG(m.id, m.evo)}</div>`).join('')}</div>
          <b class="ba-result-big">${escapeHTML(t(w === ME ? 'victory' : 'defeat'))}</b>
        </div>
        <div class="ba-result-strip"><span class="ba-result-av">${escapeHTML(this.avatars[w])}</span><span class="ba-result-title">${escapeHTML(title)}</span></div>
        ${this.canon && this.canon.resigned != null ? `<p class="ba-result-why">${escapeHTML(this.canon.timedOut ? t('timedOut') : t('resigned', { name: this.names[l] }))}</p>` : ''}
        <div class="ba-result-lose">
          ${w === ME ? '' : `<span class="ba-result-luck">${escapeHTML(t('betterLuck', { name: this.names[l] }))}</span>`}
          <div class="ba-result-losers"><span class="ba-result-av">${escapeHTML(this.avatars[l])}</span>${s.sides[l].mons.map((m, i) => `<div class="ba-result-hex${l === ME ? ' ba-face-left' : ''}"><span class="ba-result-emo">${i ? '😥' : '😭'}</span>${monsterSVG(m.id, m.evo)}</div>`).join('')}</div>
          <div class="ba-result-actions">
            ${this.link ? `<button type="button" class="gh-btn gh-btn--primary" data-role="done">${t('done')}</button>` : `
            <button type="button" class="gh-btn gh-btn--primary" data-role="again">${t('playAgain')}</button>
            <button type="button" class="gh-btn gh-btn--ghost" data-role="team">${t('newTeam')}</button>
            <button type="button" class="gh-btn gh-btn--ghost ba-result-home" data-role="home">${t('home')}</button>`}
          </div>
        </div>
      </div>`;
    this.root.querySelector('.ba-battle').appendChild(el);
    fitText(el.querySelector('.ba-result-title'), 22);
    if (!reducedMotion()) {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 350 });
      el.querySelector('.ba-result-big').animate([{ transform: 'scale(2.6)', opacity: 0 }, { transform: 'scale(.9)', opacity: 1, offset: 0.6 }, { transform: 'scale(1)', opacity: 1 }], { duration: 560, easing: 'ease-out' });
      el.querySelector('.ba-result-strip').animate([{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }], { duration: 420, delay: 250, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'backwards' });
    }
    const team = s.sides[ME].mons.map((m) => m.id);
    this.on(el.querySelector('[data-role="close"]'), 'click', () => el.remove());
    // A team with a monster that is no longer unlocked (the 2026-11-14 reorder) goes to the team pick instead.
    this.on(el.querySelector('[data-role="again"]'), 'click', () => {
      el.remove();
      const open = unlockedIds(totalWins());
      if (team.every((id) => open.includes(id))) this.startMatch(team); else this.renderDraft();
    });
    this.on(el.querySelector('[data-role="done"]'), 'click', () => { el.remove(); if (this.link) this.link.done(); });
    this.on(el.querySelector('[data-role="team"]'), 'click', () => { el.remove(); this.renderDraft(); });
    // Back to the setup screen (difficulty + Play), Matt 2026-11-14: "Play again" started a match at once and the
    // only way out was the hub. The match is over and recorded, so this costs nothing.
    this.on(el.querySelector('[data-role="home"]'), 'click', () => { el.remove(); this.recordOutcome(); this.clearSave(); this.state = null; this.renderHome('cpu'); });
    if (w === ME && this.unlockedBefore) {
      const fresh = unlockedIds(totalWins()).filter((id) => !this.unlockedBefore.includes(id));
      this.unlockedBefore = null;
      if (fresh.length) this.later(() => this.showUnlock(fresh), reducedMotion() ? 300 : 1100);
    }
  }

  /** A win that unlocked a monster: it bursts onto the screen over the result. */
  showUnlock(ids) {
    const id = ids[0];
    if (!BY_ID[id] || this.screen !== 'battle') return;
    const el = document.createElement('div');
    el.className = 'ba-unlock-ov';
    el.innerHTML = `
      <div class="ba-unlock" role="dialog" aria-modal="true" aria-label="${escapeHTML(t('newMonster'))}">
        <button type="button" class="gh-modal__close" data-role="close" aria-label="${t('close')}">&times;</button>
        <div class="ba-evo-rays"></div>
        <b class="ba-unlock-kicker">${escapeHTML(t('newMonster'))}</b>
        <div class="ba-unlock-art">${monsterSVG(id)}</div>
        <b class="ba-unlock-name">${escapeHTML(BY_ID[id].name)}</b>
      </div>`;
    (this.root.querySelector('.ba-battle') || this.root).appendChild(el);
    fitText(el.querySelector('.ba-unlock-name'), 34);
    if (!reducedMotion()) {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300 });
      el.querySelector('.ba-unlock-art').animate([{ transform: 'scale(0) rotate(-20deg)', filter: 'brightness(0) invert(1)' }, { transform: 'scale(1.2) rotate(6deg)', filter: 'brightness(2)', offset: 0.6 }, { transform: 'scale(1)', filter: 'none' }],
        { duration: 700, delay: 200, easing: 'cubic-bezier(.2,.8,.3,1.2)', fill: 'backwards' });
      el.querySelector('.ba-unlock-name').animate([{ transform: 'scale(3)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 380, delay: 700, easing: 'ease-in', fill: 'backwards' });
    }
    const close = () => { el.remove(); if (ids.length > 1) this.showUnlock(ids.slice(1)); };
    this.on(el.querySelector('[data-role="close"]'), 'click', close);
    this.on(el, 'click', (e) => { if (e.target === el) close(); });
  }

  showPause() {
    if (this.root.querySelector('.ba-pause')) return;
    if (this.link) { this.showOnlineMenu(); return; }
    const over = this.state && this.state.winner != null;
    const el = document.createElement('div');
    el.className = 'gh-overlay ba-overlay';
    el.innerHTML = `
      <div class="gh-modal ba-pause" role="dialog" aria-modal="true" aria-label="${t('paused')}">
        <button type="button" class="gh-modal__close" data-role="close" aria-label="${t('close')}">&times;</button>
        <div class="gh-modal__actions">
          ${over ? '' : `<button type="button" class="gh-btn gh-btn--primary gh-btn--block" data-role="resume">${t('resume')}</button>`}
          <button type="button" class="gh-btn ${over ? 'gh-btn--primary' : 'gh-btn--ghost'} gh-btn--block" data-role="new">${t('newMatch')}</button>
          <button type="button" class="gh-btn gh-btn--ghost gh-btn--block" data-role="help">${t('help')}</button>
          <button type="button" class="gh-btn gh-btn--ghost gh-btn--block" data-role="home">${t('home')}</button>
        </div>
      </div>`;
    this.root.appendChild(el);
    const close = () => el.remove();
    this.on(el.querySelector('[data-role="close"]'), 'click', close);
    this.on(el.querySelector('[data-role="resume"]'), 'click', close);
    this.on(el.querySelector('[data-role="help"]'), 'click', () => { close(); this.showHelp(); });
    // Leaving a match abandons it and the save is dropped. Once the player has moved it is a LOSS
    // (2026-10-29, docs/INTEGRITY-CHECKS-SPEC.md "Holes closed 2026-10-29: quitting and easier
    // settings"): two taps, the button saying so. Leaving the hub is not quitting: the save resumes it.
    const quit = (btn, go) => {
      if (this.quitCostsLoss() && btn.dataset.armed !== '1') { btn.dataset.armed = '1'; btn.textContent = t('quitLoss'); return; }
      close(); this.recordOutcome(); this.recordQuitLoss(); this.clearSave(); this.state = null; go();
    };
    this.on(el.querySelector('[data-role="new"]'), 'click', (e) => quit(e.currentTarget, () => this.renderDraft()));
    this.on(el.querySelector('[data-role="home"]'), 'click', (e) => quit(e.currentTarget, () => this.renderHome()));
  }

  /** What the match knows at its end, for the admin play log only: the seed, both teams, who opened, every move in
   *  order (side, s/e/p, tiles or monster, moves so far, ms), and each side's HP, turns, berries and evolutions. */
  _playLog(end) {
    const c = this.canon || this.state || {};
    const st = this._bstart || {};
    const sd = (q) => (q ? { hp: q.hp | 0, turns: q.turns | 0, berries: q.berries | 0, mons: (q.mons || []).map((m) => [m.id, m.evo ? 1 : 0, m.energy | 0]) } : null);
    const g = this.link && this.link.game;
    return {
      end, seed: st.seed != null ? st.seed : null, team: st.team || null, foe: st.foe || null, first: c.first, rv: c.rv || 1, arena: c.arena, tut: st.tutorial || 0,
      mv: (this._bj && this._bj.mv) || [], n: c.moveNo | 0, turns: c.turnNo | 0, win: c.winner == null ? null : c.winner, sides: (c.sides || []).map(sd),
      // t0 (epoch ms; after a resume, moved by the time away) + where the last resume began + counts (2026-11-25, trip wires).
      t0: this._bj ? this._bj.t0 : 0, rzAt: this._bj ? this._bj.rzAt | 0 : 0, rzT: this._bj ? this._bj.rzT || 0 : 0, cut: this._bj && this._bj.mv.length >= 300 ? 1 : 0,
      mine: ((this._bj && this._bj.mv) || []).filter((q) => q[0] === (this.link && this.link.seat != null ? this.link.seat : 0) && q[1] !== 'p').length, seat: this.link && this.link.seat != null ? this.link.seat : 0,
      res: this._bj ? this._bj.res : 0, rz: this._bj ? this._bj.rz | 0 : 0, ms: this._bj ? Date.now() - this._bj.t0 : 0, diff: this.diff, via: this.link ? this.link.kind : null,
      game: g ? { seed: g.seed, rv: g.rv || 1, a: g.a && g.a.name, b: g.b && g.b.name, ta: g.a && g.a.team, tb: g.b && g.b.team, log: (g.log || []).map((e) => [e.by, e.k, e.a != null ? e.a : e.m, e.b != null ? e.b : null]), over: g.over ? { winner: g.over.winner, why: g.over.why } : null } : undefined,
      // A live room (2026-11-23, Matt: "tracking every detail of every game"): its seed, both teams, who opened, this
      // phone's seat and the other person, so a live match can be replayed like the others.
      live: this.link && this.link.kind === 'live' && this.link.room ? (() => { const m = this.link.room.match || {}; return { seed: m.seed, a: m.a, b: m.b, first: m.first, rv: m.rv, seat: this.link.seat, them: (this.link.them || {}).name || null, code: this.link.room.code || null }; })() : undefined,
    };
  }

  quitCostsLoss() {
    return !this.link && !!this.state && this.state.winner == null && !this.recorded && !!this.pm;
  }

  /** Record the quit as a loss, once (`recorded`). */
  recordQuitLoss() {
    if (!this.quitCostsLoss()) return;
    this.recorded = true;
    try {
      const st = withMode(() => (modeOf(this.state)), this.diff, () => recordResult('battlearena', this.diff, false), () => ({ detail: () => matchDetail(this.state, ME, 'quit'), log: () => this._playLog('quit') }));
      if (!st) console.warn('[battle-arena] quit loss not recorded (rate gate or store refused it)');
    } catch (err) { console.error('[battle-arena] quit loss not recorded', err); }
  }

  /** The menu in an online match: Resume, what the link allows (Resign / Cancel / Decline / Claim
   *  win; live rooms: Resign is leaving), How to play, and back to the online list (challenges). */
  showOnlineMenu() {
    const over = this.state && this.state.winner != null;
    const items = over ? [] : this.link.menuItems();
    const el = document.createElement('div');
    el.className = 'gh-overlay ba-overlay';
    el.innerHTML = `
      <div class="gh-modal ba-pause" role="dialog" aria-modal="true" aria-label="${t('menu')}">
        <button type="button" class="gh-modal__close" data-role="close" aria-label="${t('close')}">&times;</button>
        <div class="gh-modal__actions">
          ${over ? '' : `<button type="button" class="gh-btn gh-btn--primary gh-btn--block" data-role="resume">${t('resume')}</button>`}
          ${items.map((it, i) => `<button type="button" class="gh-btn gh-btn--ghost gh-btn--block" data-item="${i}">${escapeHTML(it.label)}</button>`).join('')}
          <button type="button" class="gh-btn gh-btn--ghost gh-btn--block" data-role="help">${t('help')}</button>
          ${this.link.kind === 'live' && !over ? '' : `<button type="button" class="gh-btn gh-btn--ghost gh-btn--block" data-role="back">${t('online')}</button>`}
        </div>
      </div>`;
    this.root.appendChild(el);
    const close = () => el.remove();
    this.on(el.querySelector('[data-role="close"]'), 'click', close);
    this.on(el.querySelector('[data-role="resume"]'), 'click', close);
    this.on(el.querySelector('[data-role="help"]'), 'click', () => { close(); this.showHelp(); });
    this.on(el.querySelector('[data-role="back"]'), 'click', () => { close(); this.link.done(); });
    this.on(el.querySelector('.gh-modal__actions'), 'click', (e) => {
      const b = e.target.closest('[data-item]');
      if (!b) return;
      close();
      const it = items[Number(b.dataset.item)];
      if (it) it.act();
    });
  }

  /** Forget the online match (the screen that comes next is the caller's). */
  leaveOnline() {
    if (this.link) { try { this.link.destroy(); } catch {} }
    this.link = null;
    this.canon = null;
    this.state = null;
    this.inbox = [];
  }

  destroy() {
    // A match decided while its last move still animated is recorded on the way out (2026-11-13).
    if (this.screen === 'battle') { try { this.recordOutcome(); } catch (err) { console.error('[battle-arena] record on leave failed', err); } }
    this.disposed = true;
    if (this._obs) { try { this._obs.disconnect(); } catch {} this._obs = null; }
    if (this._swStart) {
      this.root.removeEventListener('touchstart', this._swStart);
      this.root.removeEventListener('touchmove', this._swMove);
      this.root.removeEventListener('touchend', this._swEnd);
      this._swStart = this._swMove = this._swEnd = null;
    }
    if (this._bs) { try { this._bs.close(); } catch {} this._bs = null; }
    if (this._backLabel) { this._backLabel = false; try { window.dispatchEvent(new CustomEvent('gamehub:backlabel', { detail: false })); } catch {} }
    if (this.link) { try { this.link.destroy(); } catch {} this.link = null; }
    this.gen++;
    try { if (window.__baTest === this) delete window.__baTest; } catch {}
    this.clearTimers();
    this.unbindAll();
    if (this.offViewport) { try { this.offViewport(); } catch {} this.offViewport = null; }
    this.root.classList.remove('ba-root', 'is-test', 'ba-adm');
    ADM_MOUNT = null;
    delete this.root.dataset.test;
    this.root.innerHTML = '';
    this.tiles = new Map();
  }
}

export function init(container) {
  if (instance) { try { instance.destroy(); } catch {} }
  instance = new BattleArena(container);
  instance.mount();
  return instance;
}

/** The hub hands a notified match to the open game (js/hub.js `openArmed`). */
export function openArmed() {
  if (instance) instance.openArmed();
}

export function destroy() {
  if (!instance) return;
  try { instance.destroy(); } finally { instance = null; }
}

/** A LIVE ROOM left through the hub's "Leave?" (js/hub.js): says it counts as a loss, then resigns.
 *  Closing the app is not leaving (destroy() only detaches; the next mount rejoins). */
export function quitCostsLoss() {
  const l = instance && instance.link;
  return !!(l && l.kind === 'live' && typeof l.leaveCosts === 'function' && l.leaveCosts());
}
export function leaveMatch() {
  const l = instance && instance.link;
  if (l && l.kind === 'live' && typeof l.leaveForGood === 'function') l.leaveForGood();
}

/** THE "AUTOSAVE / RESUME" MEANING of the contract: the match in progress is saved after every
 *  move (`gamehub.battlearena.save.v1`) and picked up on return, so leaving is lossless. */
//  The one exception: a LIVE ROOM after this player's first move, where leaving resigns (2026-11-13).
/** The hub's back (its top-left button, or the gesture it holds): true when the game stepped back itself. */
export function back() {
  if (!instance || instance.disposed || instance.backLevel() === 0) return false;
  instance.goBack();
  return true;
}

export function isInProgress() {
  return quitCostsLoss();
}

export default { init, destroy, isInProgress, openArmed, quitCostsLoss, leaveMatch, back };

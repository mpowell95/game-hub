// js/admin-ui.js - the ADMIN PAGE: the screen half of js/admin-config.js (which is the data half, and
// carries the reasoning behind every switch). Matt-only, opened from the launcher's Admin button;
// js/hub.js renders that button for nobody else and imports this file lazily, so no other device ever
// downloads it.
//
// ITS OWN PAGE, NOT A POPUP (rebuilt 2026-10-29 from Matt's approved mockup, after "it's fucking
// terrible as it is now. It's impossible for me to do anything quickly"). The old page was ten
// accordion sections of full-width rows: 33 screens with everything open, 259 name chips for seven
// hidden games, and closed headings that said nothing. Now: a full-screen page with four tabs and
// one row style everywhere (name left, value right, a tap goes deeper, like iPhone Settings).
//
//   Now      - only what needs Matt: Spelling Bee and integrity flags (Dismiss / Void / Undo) and the
//              new accounts of the last 30 days and who each is linked to (nothing to approve). Dismiss marks a flag checked
//              (adminConfig/v1/reviewed, read by nothing but this page), so the list empties.
//   Games    - every game in one grid, admin-only first. A game's page: who sees it, its testers,
//              its machines (Skeeball), what is flagged or voided in it, its players. A player's
//              page in that game holds that game's voids and the plays logged since Oct 28.
//   People   - everyone with a code. A person's page: online play, the hidden games they test,
//              every game they have a void in, what they play most.
//   Sent     - popups and Game Hub messages, who has seen or read each.
//   The gear - this phone: bug reports, update check, popups again, device id.
//
// THE LAW (root CLAUDE.md): this page writes nothing but `adminConfig/v1` (through admin-config.js,
// every write verified by re-read) and local preference keys. Every void is an overlay applied when
// numbers are DISPLAYED; nothing here deletes, resets or rewrites any player's stats, profile or
// history. (The old page's "Reset golf stats" button, a leftover from Golf's release that erased this
// phone's golf record, was removed with the rebuild at Matt's request.)
//
// Data: the whole of players/ (the admin page is the one screen that still needs the raw records, to
// void per device), beeFlags + beeAlerts, integrityFlags + integrityAlerts, and, only when a player's
// game page asks, the last 400 entries of that player's playLog/<CODE>.

import { GAMES } from './hub.js';
import { BOARDS as ALL_BOARDS, DEFAULT_BOARD, boardById, liveBoards } from '../skeeball/js/boards.js';
// Skeeball machines this page names: every machine but the archived (POPONGO, Matt 2026-11-02). Its stored racks,
// and any void on them, are untouched and still apply; `ALL_BOARDS` still counts a person's voided machines.
const BOARDS = liveBoards(ALL_BOARDS);
import { statsId, holdemBalance, GAMES as STATS_GAMES, ARCHIVED_GAMES, carriedGame } from './game-stats.js';
import { MONSTERS as BA_MONSTERS, unlockedIds as baUnlocked, monName as baName, costOf as baCost } from '../battle-arena/js/monsters.js';
import { hubIdOf } from './game-stats-ui.js';
import { dayKey } from './arcade-scores.js';
import { aggregatePlayers, buildIdentity, SOLO } from './players-agg.js';
import { ANNOUNCEMENTS, textFor } from './announce.js';
import { mergeNewDock } from './new-dock-log.js';
import { HUB_MESSAGES, hubText, readStatusFor } from './hub-messages.js';
import { isHiddenName, isHiddenDeviceId } from './hidden-players.js';
import {
  readCachedConfig, refreshAdminConfig, resolveGameLive, resolveBoardMode, setGameLive,
  resolveGameAllowed, gameAllowList, setGameAllowed, setBoardMode, resolveBoardCorrections,
  setSkeeballCorrection, corrections, resolveHoldemCorrection, setHoldemCorrection,
  resolveOnlineAllowed, setOnlineAllowed, resolveBeeUndone, setBeeUndone,
  setIntegrityVoided, resolveReviewed, setReviewed, resolveAdjust, setAdjust, setAdjustMode,
  resolveSigninAsk, setSigninAsk, setPlayVoided, resolvePlayDecision, resolveWatch, setWatch,
  courseTestingOverride, resolveCourseAllowed, courseAllowList, setCourseAllowed } from './admin-config.js';
import { COURSE_ADMIN_ONLY_BY_DEFAULT } from '../golf/js/progress.js';
import { correctionFor, snapshotOf, holdemSnapshotOf, VOIDED_MATCHES, FULL_LEVEL_GAMES } from './stats-corrections.js';
import { hitText, gameName, isVoided, activeVoids, HAND_VOIDS, PAIR_NODES, pairCodes, onlinePairs, isClearedPair, setIntegrityText } from './integrity-view.js';   // 2026-11-25: the checks are private; this page only shows
import { flagStands } from './bee-fairplay.js';
import { makeT, getLang } from './i18n.js';
import STRINGS from './strings.js';
import { backStack } from './back-stack.js';
import { personNames } from './name-history.js';
import { isPlayVoided } from './play-voids.js';
import { deskPreviewOn, setDeskPreview } from './desk-preview.js';

const t = makeT(STRINGS);
/** t() with an English fallback: js/strings.js is cache-first, so a new key can be missing for one visit. */
const tx = (key, en, p) => {
  const v = t(key, p);
  return v && v !== key ? v : String(en).replace(/\{(\w+)\}/g, (m, k) => (p && p[k] != null ? p[k] : m));
};
const esc = (s) => String(s == null ? '' : s)
  .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const obj = (v) => (v && typeof v === 'object' ? v : {});
const fmt = (n) => (Math.floor(+n || 0)).toLocaleString(getLang() === 'es' ? 'es-ES' : 'en-US');
const locale = () => (getLang() === 'es' ? 'es-ES' : 'en-US');
const shortDate = (ms) => { try { return ms ? new Date(ms).toLocaleDateString(locale(), { month: 'short', day: 'numeric' }) : ''; } catch { return ''; } };
const ymdDate = (ymd) => { const [y, m, d] = String(ymd || '').split('-').map(Number); return y ? shortDate(new Date(y, m - 1, d).getTime()) : ''; };
const when = (ms) => { try { return new Date(ms).toLocaleString(locale(), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }); } catch { return ''; } };
function seen(ms) {
  if (!ms) return '';
  const d = new Date(ms), now = new Date();
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const y = new Date(now); y.setDate(y.getDate() - 1);
  const w = same(d, now) ? tx('adm_today', 'today') : same(d, y) ? tx('adm_yesterday', 'yesterday') : shortDate(ms);
  return tx('adm_seen', 'seen {when}', { when: w });
}

/** A GAMES entry's title in the active language (the registry holds either a string or {en,es}). */
function titleText(g) {
  const v = g.title;
  return typeof v === 'string' ? v : (v && (v[getLang()] || v.en)) || g.id;
}
const hubGame = (hubId) => GAMES.find((g) => g.id === hubId) || null;
/** The stats id behind a hub tile, or null (Course Creator records nothing). */
const statsOf = (hubId) => STATS_GAMES.find((s) => hubIdOf(s) === hubId) || null;
const titleOfStats = (sid) => { const g = hubGame(hubIdOf(sid)); return g ? titleText(g) : gameName(sid); };
const isLiveGame = (cfg, g) => resolveGameLive(cfg, g.id, !g.devOnly);

// --- icons ----------------------------------------------------------------------------------------
const svg = (d, size = 18, w = 2.4) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  back: svg('<path d="M15 18l-6-6 6-6"/>', 24),
  chev: svg('<path d="M9 6l6 6-6 6"/>'),
  check: svg('<path d="M5 12l5 5 9-10"/>', 22, 2.8),
  plus: svg('<path d="M12 5v14M5 12h14"/>', 22),
  minus: svg('<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>', 22, 2.2),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>', 24, 2),
  now: svg('<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>', 26, 2),
  games: svg('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>', 26, 2),
  people: svg('<circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6"/><path d="M16 4a4 4 0 0 1 0 8"/><path d="M22 21c0-3-2-5-5-5.5"/>', 26, 2),
  sent: svg('<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/>', 26, 2),
};

// --- css ----------------------------------------------------------------------------------------
function ensureCss() {
  if (document.getElementById('adm-css')) return;
  const style = document.createElement('style');
  style.id = 'adm-css';
  style.textContent = `
  html.adm-open, html.adm-open body { overflow: hidden; }
  .adm-page { --a-bg:#f2f4f8; --a-card:#fff; --a-ink:#111826; --a-mut:#5b6678; --a-line:rgba(16,36,58,.12);
    --a-blue:#1462c8; --a-red:#b93d14; --a-bar:#fafbfd; --a-chev:#a3adbb; --a-on:#7a5200; --a-field:#e6e9ef; --a-sheet:#f6f7fa;
    position: fixed; inset: 0; z-index: 400; display: flex; flex-direction: column; background: var(--a-bg); color: var(--a-ink);
    font-family: -apple-system, "SF Pro Text", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
  html.gh-dark .adm-page { --a-bg:#0d1422; --a-card:#182132; --a-ink:#eef2f8; --a-mut:#8a97ab; --a-line:rgba(190,214,244,.12);
    --a-blue:#5aa2ff; --a-red:#ff8a65; --a-bar:#111a2a; --a-chev:#56637a; --a-on:#ffce3a; --a-field:#1f2a3d; --a-sheet:#121a29; }
  .adm-page button { font: inherit; color: inherit; touch-action: manipulation; cursor: pointer; }
  .adm-nav { flex: none; box-sizing: content-box; height: 44px; padding: var(--gh-st, env(safe-area-inset-top, 0px)) 16px 0; margin-top: 6px; display: flex; align-items: center; justify-content: space-between; }
  .adm-nb { display: inline-flex; align-items: center; gap: 1px; height: 44px; margin-left: -9px; padding: 0 8px 0 0; background: none; border: 0; color: var(--a-blue) !important; font-size: 17px !important; font-weight: 500; max-width: 70%; }
  .adm-nb span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .adm-ni { width: 44px; height: 44px; margin-right: -10px; display: flex; align-items: center; justify-content: center; background: none; border: 0; color: var(--a-blue) !important; }
  .adm-lt { flex: none; margin: 0 16px 2px; font-size: 32px; font-weight: 800; letter-spacing: -.02em; line-height: 1.15; }
  .adm-main { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; padding: 0 16px 24px; }
  .adm-gh { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin: 20px 14px 7px; font-size: 13px; font-weight: 600; letter-spacing: .03em; text-transform: uppercase; color: var(--a-mut); }
  .adm-gh b { font-weight: 700; color: var(--a-ink); opacity: .8; }
  .adm-gh .adm-ga { margin-left: auto; font-size: 15px; text-transform: none; letter-spacing: 0; font-weight: 500; color: var(--a-blue); background: none; border: 0; padding: 0; min-height: 32px; }
  .adm-grp { background: var(--a-card); border-radius: 12px; overflow: hidden; }
  .adm-grp.first { margin-top: 10px; }
  .adm-r { position: relative; display: flex; align-items: center; gap: 12px; min-height: 52px; width: 100%; box-sizing: border-box; padding: 0 14px; background: none; border: 0; text-align: left; }
  .adm-r + .adm-r::before { content: ""; position: absolute; top: 0; left: 14px; right: 0; border-top: 1px solid var(--a-line); }
  .adm-r.i + .adm-r.i::before { left: 54px; }
  .adm-em { width: 28px; font-size: 22px; line-height: 1; text-align: center; flex: none; }
  .adm-tx { flex: 1; min-width: 0; padding: 10px 0; }
  .adm-t { font-size: 16px; line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .adm-s { font-size: 13px; line-height: 1.3; color: var(--a-mut); margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .adm-s.wrap { white-space: normal; }
  .adm-r.wrap .adm-t, .adm-r.wrap .adm-s { white-space: normal; }
  .adm-v { flex: none; max-width: 55%; font-size: 16px; color: var(--a-mut); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .adm-v.x { color: var(--a-red); }
  .adm-cv { flex: none; display: flex; color: var(--a-chev); margin-right: -4px; }
  .adm-ck { flex: none; display: flex; color: var(--a-blue); width: 22px; }
  .adm-a { flex: none; min-height: 44px; min-width: 44px; padding: 0 6px; background: none; border: 0; font-size: 16px !important; font-weight: 600; color: var(--a-blue) !important; }
  .adm-a.x { color: var(--a-red) !important; }
  .adm-link { color: var(--a-blue); }
  .adm-danger { color: var(--a-red); }
  .adm-code { flex: none; font: 500 13px ui-monospace, Menlo, monospace; color: var(--a-mut); letter-spacing: .03em; }
  .adm-pl { flex: none; width: 28px; display: flex; justify-content: center; color: var(--a-blue); }
  .adm-rm { flex: none; width: 28px; display: flex; justify-content: center; color: var(--a-red); background: none; border: 0; min-height: 44px; padding: 0; }
  .adm-sw { flex: none; width: 51px; height: 31px; border-radius: 16px; border: 0; padding: 2px; box-sizing: border-box; background: #8e98a8; display: flex; justify-content: flex-start; }
  html.gh-dark .adm-sw { background: #39465c; }
  .adm-sw::after { content: ""; width: 27px; height: 27px; border-radius: 14px; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.4); }
  .adm-sw[aria-pressed="true"] { background: #1769d4 !important; justify-content: flex-end; }
  .adm-empty { margin: 10px 14px; font-size: 15px; color: var(--a-mut); }
  .adm-search { display: flex; align-items: center; gap: 8px; min-height: 40px; margin-top: 8px; padding: 0 10px; border-radius: 10px; background: var(--a-field); color: var(--a-mut); }
  .adm-search input { flex: 1; min-width: 0; background: none; border: 0; outline: 0; color: var(--a-ink); font: 400 17px -apple-system, system-ui, sans-serif; user-select: text; -webkit-user-select: text; }
  .adm-search input::placeholder { color: var(--a-mut); }
  .adm-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
  .adm-tile { position: relative; height: 44px; box-sizing: border-box; border-radius: 10px; background: var(--a-card); border: 0; display: flex; align-items: center; justify-content: center; text-align: center; padding: 0 5px; font-size: 12.5px !important; font-weight: 500; line-height: 1.15; }
  .adm-tile.hid { background: transparent; border: 1.5px dashed #c99a00; }
  html.gh-dark .adm-tile.hid { border-color: #ffce3a; }
  .adm-bdg { position: absolute; top: -6px; right: -4px; height: 18px; min-width: 18px; padding: 0 5px; box-sizing: border-box; border-radius: 9px; background: #ffce3a; color: #14110a; font-size: 11px; font-weight: 800; display: flex; align-items: center; justify-content: center; }
  .adm-bdg.f { background: #E0532F; color: #fff; border-radius: 4px; }
  .adm-hero { flex: none; display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 0 16px 4px; }
  .adm-av { width: 76px; height: 76px; border-radius: 38px; background: var(--a-card); display: flex; align-items: center; justify-content: center; font-size: 42px; line-height: 1; }
  .adm-hn { margin: 4px 0 0; font-size: 24px; font-weight: 800; text-align: center; }
  .adm-hs { font-size: 14px; color: var(--a-mut); }
  .adm-hs code { font: 500 14px ui-monospace, Menlo, monospace; letter-spacing: .03em; }
  .adm-tabbar { flex: none; display: flex; padding-bottom: env(safe-area-inset-bottom, 0px); background: var(--a-bar); border-top: 1px solid var(--a-line); }
  .adm-tab { flex: 1; position: relative; height: 52px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; font-size: 11px !important; font-weight: 600; color: var(--a-mut) !important; background: none; border: 0; padding: 0; }
  .adm-tab[aria-current="page"] { color: var(--a-on) !important; font-weight: 800; }
  .adm-tab[aria-current="page"]::before { content: ""; position: absolute; top: 0; left: 30%; right: 30%; height: 3px; border-radius: 0 0 3px 3px; background: #ffce3a; }
  .adm-tab .adm-bdg { top: 3px; left: calc(50% + 6px); right: auto; background: #E0532F; color: #fff; }
  .adm-toast { position: absolute; left: 16px; right: 16px; bottom: calc(64px + env(safe-area-inset-bottom, 0px)); z-index: 3; padding: 12px 14px; border-radius: 12px;
    background: #1f2a3d; color: #eef2f8; font-size: 15px; font-weight: 600; box-shadow: 0 6px 20px rgba(0,0,0,.4); pointer-events: none; opacity: 0; transform: translateY(8px); transition: opacity .15s, transform .15s; }
  .adm-toast.on { opacity: 1; transform: none; }
  .adm-toast.err { background: #7a2410; }
  .adm-dim { position: absolute; inset: 0; z-index: 4; background: rgba(3,7,14,.55); }
  .adm-sheet { position: absolute; left: 0; right: 0; bottom: 0; z-index: 5; max-height: calc(100% - var(--gh-st, env(safe-area-inset-top, 0px)) - 20px); display: flex; flex-direction: column;
    background: var(--a-sheet); border-radius: 14px 14px 0 0; padding-bottom: env(safe-area-inset-bottom, 0px); }
  .adm-sheet.tall { top: calc(var(--gh-st, env(safe-area-inset-top, 0px)) + 20px); }
  .adm-sh { flex: none; height: 56px; display: flex; align-items: center; justify-content: space-between; padding: 0 16px; }
  .adm-sh b { font-size: 17px; }
  .adm-sh button { min-height: 44px; background: none; border: 0; color: var(--a-blue) !important; font-size: 17px !important; font-weight: 700; padding: 0; }
  .adm-sbody { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 16px 20px; }
  .adm-sbody .adm-search { margin: 0 0 10px; }
  .adm-pending { opacity: .5; }
  .adm-busy .adm-main, .adm-busy .adm-sbody { pointer-events: none; }`;
  document.head.appendChild(style);
}

// --- state ----------------------------------------------------------------------------------------

let _host = null;
let _onKey = null;
let _busy = false;
/** Every synced device record. null while the first read is on its way, {} offline. */
let _players = null;
let _offline = false;
let _bee = {};
let _integ = {};
let _pairTilt = 0;   // games under which a pair's margin counts for less (the server's published number; 0 = not scaled)
let _newAcc = {};           // newAccounts/ (2026-12-22): { <CODE>: { at, name, ref, links } }, written by the server
let _signins = [];          // Allow / Deny sign in (2026-11-15, js/signin-ask.js): every waiting request, any code
const _signinSeen = new Set(); // requests this page has stamped as seen on this open
let _agg = null;            // per render: aggregatePlayers with every display correction applied
let _aggRaw = null;         // per render: the same without them (what is on the phones)
let _ident = null;
let _acts = [];             // per render: every tappable thing's closure, by data-a index
const TAB_KEY = 'gamehub.adminTab.v1';
let _tab = 'now';
let _stack = [];            // pushed views inside the current tab
let _sheet = null;          // { k: 'tools' } | { k: 'pick', hub }
let _edit = false;          // testers list in remove mode
let _toastTimer = 0;
let _backRoot = null;      // the root back button's word: 'Profile' when opened from the profile page
let _tapped = null;         // the element of the last tap, dimmed while its write runs
const _filters = new Map(); // search box selector -> what is typed, kept across repaints
const _scroll = new Map();  // view key -> scrollTop
const _opens = new Map();   // player code -> app opens (js/open-log.js), newest first | 'loading' | 'error'
const _addrs = new Map();  // player code -> { rows: ipLog entries newest first, seen: { addr: ipSeen/<addr> } } | 'loading' | 'error'
const _plays = new Map();   // player code -> playLog entries (newest first) | 'loading' | 'error'
let _names = null;           // Names and other accounts (2026-11-24): { usernames, nameLog } | 'loading' (read on first person page)
let _pairSrc = null;        // Online pairs: { indexes, usernames } | 'loading' (read on first open)
let _adjType = new Map();  // Adjust: stats game id -> the game type picked ('' = Standard)
let _peopleAll = false;     // People tab: false = played in the last 30 days (Matt, 2026-11-09), true = everyone

const loading = () => _players === null;
const act = (fn) => { _acts.push(fn); return `data-a="${_acts.length - 1}"`; };

async function readNodes(paths) {
  try {
    const { getStatsApp } = await import('./firebase-boot.js');
    const boot = await getStatsApp();
    if (!boot) return {};
    const get = async (p) => { try { const s = await boot.api.get(boot.api.ref(boot.db, p)); return s && s.exists() ? s.val() : {}; } catch { return {}; } };
    const vals = await Promise.all(paths.map(get));
    return Object.fromEntries(paths.map((p, i) => [p, vals[i]]));
  } catch { return {}; }
}
/** usernames/ + nameLog/ for the person page's Names and Other accounts (read once per admin open). */
function loadNames() {
  if (_names) return;
  _names = 'loading';
  readNodes(['usernames', 'nameLog']).then((r) => { _names = { usernames: r.usernames || {}, nameLog: r.nameLog || {} }; if (_host && !_busy) render(); });
}
/** Spelling Bee's server flags and missing-log alerts (functions/bee.js). {flags, alerts}, {} offline. */
async function readBee() {
  const r = await readNodes(['beeFlags', 'beeAlerts']);
  return { flags: r.beeFlags || {}, alerts: r.beeAlerts || {} };
}
/** Every game's integrity flags and match alerts (functions/integrity.js). {flags, alerts}, {} offline. */
async function readIntegrity() {
  // integrityText/v1 (2026-11-25): each rule's words and the display numbers, written by the server (the checks are private).
  const r = await readNodes(['integrityFlags', 'integrityAlerts', 'integrityText/v1']);
  const words = r['integrityText/v1'] || {};
  setIntegrityText(words.rules || {});
  _pairTilt = Number(obj(words.limits).LOPSIDED_MIN_WINS) || 0;
  return { flags: r.integrityFlags || {}, alerts: r.integrityAlerts || {} };
}
async function readPlayers() {
  try { return await (await import('./stats-net.js')).readPlayersOnce({ fresh: true }); } catch { return {}; }
}
/** The last 400 play-log entries of one code (admin-read), newest first. Only what a player's game page asks for. */
/** Every app open of one code (js/open-log.js, 2026-11-25): the play log's `g: 'hub'` entries, newest 300. */
async function readOpens(code) {
  _opens.set(code, 'loading');
  render();
  try {
    const { getStatsApp } = await import('./firebase-boot.js');
    const boot = await getStatsApp();
    if (!boot) throw new Error('offline');
    const { api, db } = boot;
    const snap = await api.get(api.query(api.ref(db, `playLog/${code}`), api.orderByChild('g'), api.equalTo('hub'), api.limitToLast(300)));
    const rows = [];
    if (snap && snap.exists()) snap.forEach((c) => { rows.push(Object.assign({ id: c.key }, c.val())); });
    rows.sort((a, b) => (+b.t || 0) - (+a.t || 0));
    _opens.set(code, rows);
  } catch (err) {
    console.error('[admin] opens read failed', err);
    _opens.set(code, 'error');
  }
  render();
}
/** A device id as Matt reads it: "iPhone 402x874 app", from that device's own record. */
function deviceWord(devId, fallback) {
  const rec = Object.entries(_players || {}).find(([id]) => id.slice(0, 36) === String(devId || '').slice(0, 36));
  const d = obj(rec && rec[1].device);
  const sc = obj(d.screen);
  const kind = String(d.device || '').split('·')[0].trim() || '';
  return [kind, sc.w ? `${sc.w}x${sc.h}` : '', d.browser || ''].filter(Boolean).join(' ') || fallback || String(devId || '').slice(0, 8);
}
/** Internet addresses (2026-11-25, Matt: "C ok, fix"; functions-ip ipSeen): ipLog/<code>, then ipSeen/<address> for
 *  each, so a private window or cleared browser on the same address shows as another account. */
async function readAddrs(code) {
  _addrs.set(code, 'loading');
  render();
  try {
    const r = await readNodes([`ipLog/${code}`]);
    const rows = Object.values(r[`ipLog/${code}`] || {}).filter((x) => x && x.ip).sort((a, b) => (+b.at || 0) - (+a.at || 0));
    const keyOf = (ip) => String(ip).replace(/\./g, '_').replace(/:/g, '-');
    const ips = [...new Set(rows.map((x) => x.ip))].slice(0, 40);
    const seenR = await readNodes(ips.map((ip) => `ipSeen/${keyOf(ip)}`));
    const seen = {};
    for (const ip of ips) seen[ip] = seenR[`ipSeen/${keyOf(ip)}`] || {};
    _addrs.set(code, { rows, seen });
  } catch (err) {
    console.error('[admin] addresses not read', err);
    _addrs.set(code, 'error');
  }
  if (_host && !_busy) render();
}
function addrsHTML(code) {
  const got = _addrs.get(code);
  const head = gh(tx('adm_addrs', 'Internet addresses'), tx('adm_since_opens', 'since Nov 25'));
  if (!got) return head + grp([more(tx('adm_show_addrs', 'Show internet addresses'), () => readAddrs(code))]);
  if (got === 'loading') return head + waitBody();
  if (got === 'error') return head + grp([more(tx('adm_retry', 'Try again'), () => readAddrs(code))]);
  if (!got.rows.length) return head + `<p class="adm-empty">${esc(tx('adm_no_opens', 'None yet.'))}</p>`;
  const nameOfKey = (k, c) => {
    const cd = /^u_/.test(k) ? String(c || '') : k;
    const g = cd ? (_agg || []).find((x) => (x.playerId || '').toUpperCase() === cd) : null;
    const who = g ? (g.name || cd) : cd;
    return /^u_/.test(k) ? `${tx('adm_addr_newsignin', 'a new sign-in')}${who ? ` (${tx('adm_addr_says', 'says')} ${who})` : ''}` : who;
  };
  const byIp = new Map();
  for (const x of got.rows) { const b = byIp.get(x.ip) || { ip: x.ip, n: 0, last: 0, devs: new Set() }; b.n++; b.last = Math.max(b.last, +x.at || 0); if (x.k) b.devs.add(x.k); byIp.set(x.ip, b); }
  const lines = [...byIp.values()].map((b) => {
    const others = Object.entries(got.seen[b.ip] || {}).filter(([k]) => k !== code).map(([k, v]) => `${nameOfKey(k, v && v.c)} ${when(+(v && v.last) || 0)}`);
    return row({ title: b.ip, sub: `${b.n}x · ${when(b.last)} · ${b.devs.size} ${b.devs.size === 1 ? tx('adm_addr_dev', 'device') : tx('adm_addr_devs', 'devices')}${others.length ? ` · ${tx('adm_addr_also', 'also')}: ${others.join(', ')}` : ''}` });
  });
  return head + grp(lines);
}
function opensHTML(code) {
  const got = _opens.get(code);
  const head = gh(tx('adm_opens', 'Logins and activity'), tx('adm_since_opens', 'since Nov 25'));
  if (!got) return head + grp([more(tx('adm_show_opens', 'Show logins and activity'), () => readOpens(code))]);
  if (got === 'loading') return head + waitBody();
  if (got === 'error') return head + grp([more(tx('adm_retry', 'Try again'), () => readOpens(code))]);
  if (!got.length) return head + `<p class="adm-empty">${esc(tx('adm_no_opens', 'None yet.'))}</p>`;
  const dur = (n) => (n >= 3600 ? `${Math.floor(n / 3600)} h ${Math.round((n % 3600) / 60)} min` : n >= 60 ? `${Math.round(n / 60)} min` : `${n | 0} s`);
  const gameName = (id) => { const g = GAMES.find((x) => x.id === id); return g ? titleText(g) : id; };
  const ACCT = { name: tx('adm_acct_name', 'changed name'), link: tx('adm_acct_link', 'linked a device'), thatsme: tx('adm_acct_me', 'joined on a new device'), reset: tx('adm_acct_reset', 'Reset profile') };
  const line = (x) => {
    let d = {}; try { d = JSON.parse(x.x || '{}') || {}; } catch { d = {}; }
    const where = `${deviceWord(x.k, x.w)}${x.w ? ` · ${String(x.w).split(' ')[0]}` : ''}`;
    const flags = [d.newDevice ? tx('adm_new_browser', 'NEW browser') : '', d.quotaMB != null && d.quotaMB < 200 ? tx('adm_maybe_private', 'maybe private') : '', d.wd ? 'automated' : ''].filter(Boolean).join(', ');
    switch (x.e) {
      case 'open': return { t: tx('adm_open_open', 'Opened'), s: `${where}${flags ? ` · ${flags}` : ''}${x.r ? ` · ${x.r}` : ''}` };
      case 'return': return { t: tx('adm_open_return', 'Came back'), s: `${where} · ${tx('adm_away', 'away')} ${dur(d.away || 0)}${flags ? ` · ${flags}` : ''}` };
      case 'hide': return { t: tx('adm_open_hide', 'Left the app'), s: `${where} · ${tx('adm_on_screen', 'on screen')} ${dur(d.secs || 0)}${d.game ? ` · ${gameName(d.game)}` : ''}` };
      case 'game': return { t: `${tx('adm_open_game', 'Played')} ${gameName(d.id)}`, s: where };
      case 'leave': return { t: `${tx('adm_open_leave', 'Left')} ${gameName(d.id)}`, s: `${where} · ${dur(d.secs || 0)}` };
      case 'account': return { t: ACCT[d.what] || tx('adm_acct', 'Account change'), s: `${d.from || d.to ? `${d.from || '(no name)'} -> ${d.to || '(no name)'} · ` : ''}${where}` };
      case 'push': {
        const got = Array.isArray(d.got) ? d.got : [];
        const bad = got.filter((g) => !g.ok).length;
        return { t: `${tx('adm_push_got', 'Notifications reached the phone')}: ${got.length}`, s: `${where} · ${tx('adm_push_shown', 'still showing')} ${Array.isArray(d.shown) ? d.shown.length : 0}${bad ? ` · ${bad} ${tx('adm_push_failed', 'failed to show')}` : ''}${d.perm && d.perm !== 'granted' ? ` · ${d.perm}` : ''}` };
      }
      default: return { t: String(x.e || ''), s: where };
    }
  };
  return head + grp(got.slice(0, 300).map((x) => { const l = line(x); return row({ title: `${when(+x.t)} · ${l.t}`, sub: l.s }); }));
}
async function readPlays(code) {
  _plays.set(code, 'loading');
  render();
  try {
    const { getStatsApp } = await import('./firebase-boot.js');
    const boot = await getStatsApp();
    if (!boot) throw new Error('offline');
    const { api, db } = boot;
    const snap = await api.get(api.query(api.ref(db, `playLog/${code}`), api.orderByKey(), api.limitToLast(400)));
    const rows = [];
    if (snap && snap.exists()) snap.forEach((c) => { rows.push(Object.assign({ id: c.key }, c.val())); });
    rows.sort((a, b) => (+b.t || 0) - (+a.t || 0));
    _plays.set(code, rows);
  } catch (err) {
    console.error('[admin] play log read failed', err);
    _plays.set(code, 'error');
  }
  render();
}

// --- people ---------------------------------------------------------------------------------------

function allCorrections(cfg) {
  return Object.assign({}, corrections(), { integrity: activeVoids((_integ && _integ.flags) || {}, cfg) });
}
/** Device ids per person key. */
function idsOf(key) {
  const out = [];
  for (const id of Object.keys(_players || {})) if (_ident.keyFor(((_players[id] || {}).profile) || {}, id) === key) out.push(id);
  return out;
}
const personByKey = (key) => (_agg || []).find((g) => g.key === key) || null;
const rawByKey = (key) => (_aggRaw || []).find((g) => g.key === key) || null;
/** One row per PERSON with a player code, A-Z: the leaderboard's people. */
function codedPeople() {
  const out = new Map();
  for (const g of _agg || []) {
    const code = (g.playerId || '').trim().toUpperCase();
    if (!code || isHiddenName(g.name)) continue;
    if (!out.has(code)) out.set(code, g);
  }
  return [...out.values()].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
}
/** One row per PLAYER CODE, newest record's name (two codes of one person are two accounts). */
function codesSeen() {
  const out = new Map();
  for (const rec of Object.values(_players || {})) {
    const p = (rec && rec.profile) || {};
    const code = String(p.playerId || '').trim().toUpperCase();
    if (!code) continue;
    const at = Number(rec.updatedAt) || 0;
    const games = obj((rec.stats || {}).games);
    let plays = 0; const played = new Set();
    for (const [gid, g] of Object.entries(games)) { const n = +(obj(obj(g).total).played) || 0; if (n) { plays += n; played.add(gid); } }
    const cur = out.get(code);
    if (!cur) out.set(code, { code, name: String(p.name || '').trim() || code, emoji: p.emoji || '', at, plays, games: played });
    else {
      cur.plays += plays; for (const x of played) cur.games.add(x);
      if (at >= cur.at) Object.assign(cur, { name: String(p.name || '').trim() || code, emoji: p.emoji || cur.emoji, at });
    }
  }
  return out;
}
const whoHTML = (emoji, name) => `<span class="adm-em">${esc(emoji || '🙂')}</span>`;
const personOfCode = (code) => (_agg || []).find((g) => (g.playerId || '').toUpperCase() === code) || null;
const playsIn = (g, sid) => +(obj(obj(obj(g && g.games)[sid]).total).played) || 0;
/** The games a person has played, most first. ARCHIVED games (Pinball, old Pool, Pipes) stay stored, untouched, and
 *  out of every list, as on the leaderboard. */
const gamesPlayed = (p) => Object.keys(obj(p && p.games)).filter((sid) => !ARCHIVED_GAMES.includes(sid) && playsIn(p, sid) > 0)
  .sort((a, b) => playsIn(p, b) - playsIn(p, a));

// --- the flags ------------------------------------------------------------------------------------

const langOf = (bk) => (String(bk).startsWith('es-') ? 'ES' : 'EN');
/** Every Spelling Bee flag: {bk, code, f, stands, voided, at}. */
function beeFlags(cfg) {
  const out = [];
  for (const [bk, byCode] of Object.entries(obj(_bee.flags))) {
    for (const [code, f] of Object.entries(obj(byCode))) {
      const stands = flagStands(f);
      out.push({ bk, code, f: obj(f), stands, voided: stands && !resolveBeeUndone(cfg, bk, code), at: Number(obj(f).at) || 0 });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}
/** Every integrity flag on a record's game: {id, gid, list, voided, at, hand}. */
function integFlags(cfg) {
  const flags = obj(_integ.flags);
  const keys = new Set();
  for (const [id, games] of Object.entries(flags)) for (const gid of Object.keys(obj(games))) keys.add(`${id}|${gid}`);
  for (const [id, games] of Object.entries(HAND_VOIDS)) for (const gid of Object.keys(games)) keys.add(`${id}|${gid}`);
  for (const [id, games] of Object.entries(obj(obj(cfg.integrity).void))) for (const gid of Object.keys(obj(games))) keys.add(`${id}|${gid}`);
  const out = [];
  for (const key of keys) {
    const [id, gid] = key.split('|');
    const list = Object.entries(obj(obj(flags[id])[gid])).map(([rule, f]) => Object.assign({ rule }, obj(f)));
    const at = Math.max(0, ...list.map((f) => Number(f.when) || 0));
    const hand = !!obj(HAND_VOIDS[id])[gid];
    out.push({ id, gid, list, voided: isVoided(flags, cfg, id, gid), at, hand });
  }
  return out.sort((a, b) => b.at - a.at);
}
const nodeGame = (node) => (node === 'hoops' ? 'hoops4' : node);
/** The online-match alerts: {key, rk, a, gid, at}. */
function matchAlerts() {
  const out = [];
  for (const [key, byRule] of Object.entries(obj(_integ.alerts))) {
    if (isClearedPair(key)) continue;   // Matt cleared this pair (js/integrity.js CLEARED_PAIRS); the row stays stored
    for (const [rk, a] of Object.entries(obj(byRule))) out.push({ key, rk, a: obj(a), gid: nodeGame(String(key).split('~')[0]), at: Number(obj(a).when) || 0 });
  }
  return out.sort((a, b) => b.at - a.at);
}
function recName(id, fallback) {
  const rec = obj(obj((_players || {})[id]).profile);
  return rec.name || fallback || id;
}
function recEmoji(id) { return obj(obj((_players || {})[id]).profile).emoji || ''; }

/** Write, then mark the flag checked: a decision made is a flag dealt with. */
const andReview = (write, kind, a, b) => async () => {
  const r = await write();
  if (!r || !r.ok) return r;
  return setReviewed(kind, a, b, true);
};

/** ALLOW / DENY SIGN IN (2026-11-15): answer a waiting request, then read the list again. */
async function answerSignin(r, allow) {
  const m = await import('./signin-ask.js');
  m.noteSeen(r.code, r.id, allow ? 'allow' : 'deny');
  const res = await m.answerRequest(r.code, r.id, allow);
  _signins = await m.readAllWaiting();
  return res;
}
/** Who saw it: "Seen 3x · Notified" (seen/<uid> stamps from every phone and this page; pushedAt from the server). */
function signinSeenText(r) {
  const n = Object.values(obj(r.seen)).reduce((a, x) => a + ((obj(x).n | 0) || 0), 0);
  return [n ? tx('adm_signin_seen', 'Seen {n}x', { n }) : '', r.pushedAt ? tx('adm_signin_pushed', 'Notified') : ''].filter(Boolean).join(' · ');
}

/** Who a new account is linked to, in words (newAccounts/<CODE>/links, written by the server). */
function linkText(code) {
  const links = obj(obj(_newAcc[code]).links), seenC = codesSeen();
  const W = { browser: tx('adm_ln_browser', 'Same browser as {n}'), device: tx('adm_ln_device', 'Same internet and device type as {n}'), net: tx('adm_ln_net', 'Same internet as {n}') };
  return Object.keys(W).map((w) => {
    const names = Object.keys(links).filter((c) => obj(links[c]).w === w).map((c) => (seenC.get(c) || {}).name || obj(_newAcc[c]).name || c);
    return names.length ? W[w].replace('{n}', names.join(', ')) : '';
  }).filter(Boolean).join(' · ');
}
/** Where it was opened from, short. No source reported = a link that was sent, typed, or saved. */
function refText(ref) {
  const s = String(ref || '');
  if (!s || /mpowell95\.github\.io/.test(s)) return tx('adm_ref_direct', 'Direct link');
  if (/github\.com/.test(s)) return tx('adm_ref_from', 'From {s}').replace('{s}', 'GitHub');
  return tx('adm_ref_from', 'From {s}').replace('{s}', s.replace(/^https?:\/\/(www\.)?/, '').split('/')[0].slice(0, 30));
}
/** New accounts of the last 30 days (2026-12-22, Matt: "Show me new accounts. But don't require me to approve"). */
function newAccountRows(cfg) {
  const seenC = codesSeen(), since = Date.now() - ACTIVE_MS;
  // One place at a time: a linked account stands under Flags until it is dismissed, then here.
  const flagged = new Set(matchAlerts().filter((m) => m.gid === 'acct' && !m.a.ok && !resolveReviewed(cfg, 'ma', m.key, m.rk)).map((m) => m.key.slice(5)));
  return Object.entries(obj(_newAcc)).filter(([c, a]) => (+obj(a).at || 0) > since && !flagged.has(c)).sort((a, b) => b[1].at - a[1].at).map(([c, a]) => {
    const p = seenC.get(c) || {}, g = personOfCode(c);
    return row({ cls: 'wrap', icon: whoHTML(p.emoji), title: p.name || a.name || c,
      sub: [shortDate(a.at), p.plays === 1 ? tx('adm_1_play', '1 play') : tx('adm_n_plays', '{n} plays', { n: fmt(p.plays || 0) }), refText(a.ref)].join(' · '), sub2: linkText(c),
      ...(g ? { go: () => push({ k: 'person', key: g.key }) } : {}) });
  });
}

/** Everything on the Now tab: [{group, rowHTML}] built from the flags Matt has not checked yet. */
function nowRows(cfg) {
  const rows = { flags: [], signin: [] };
  for (const r of _signins) {
    rows.signin.push(row({
      title: r.name || '', sub: [r.device || '', when(+r.at || 0)].filter(Boolean).join(' · '), sub2: signinSeenText(r),
      acts: [btn(tx('si_deny', 'Deny'), () => answerSignin(r, false), 'x'), btn(tx('si_allow', 'Allow'), () => answerSignin(r, true))],
    }));
  }
  const codes = codesSeen();
  for (const b of beeFlags(cfg)) {
    if (!b.stands || resolveReviewed(cfg, 'bee', b.bk, b.code)) continue;
    const p = codes.get(b.code) || {};
    rows.flags.push(row({ cls: 'wrap',
      icon: whoHTML(p.emoji), title: p.name || b.f.name || b.code,
      sub: `${titleOfStats('spellingbee')} · ${shortDate(b.at)} ${langOf(b.bk)} · ${b.voided ? tx('adm_voided', 'Voided') : tx('adm_counts', 'Counts')}`,
      sub2: b.f.summary || '',
      acts: [
        btn(tx('adm_keep', 'Dismiss'), () => setReviewed('bee', b.bk, b.code, true)),
        b.voided ? btn(tx('adm_undo', 'Undo'), andReview(() => setBeeUndone(b.bk, b.code, true), 'bee', b.bk, b.code))
          : btn(tx('adm_void', 'Void'), andReview(() => setBeeUndone(b.bk, b.code, false), 'bee', b.bk, b.code), 'x'),
      ],
    }));
  }
  for (const f of integFlags(cfg)) {
    if (f.hand || !f.list.length || resolveReviewed(cfg, 'iv', f.id, f.gid)) continue;
    const f0 = f.list[0];
    rows.flags.push(row({ cls: 'wrap',
      icon: whoHTML(recEmoji(f.id)), title: recName(f.id, f0.name),
      sub: `${titleOfStats(f.gid)}${f.at ? ` · ${shortDate(f.at)}` : ''} · ${f.voided ? tx('adm_voided', 'Voided') : tx('adm_counts', 'Counts')}`,
      sub2: f.list.map((x) => hitText(x)).join('; '),
      acts: [
        btn(tx('adm_keep', 'Dismiss'), () => setReviewed('iv', f.id, f.gid, true)),
        f.voided ? btn(tx('adm_undo', 'Undo'), andReview(() => setIntegrityVoided(f.id, f.gid, false), 'iv', f.id, f.gid))
          : btn(tx('adm_void', 'Void'), andReview(() => setIntegrityVoided(f.id, f.gid, true), 'iv', f.id, f.gid), 'x'),
      ],
    }));
  }
  for (const m of matchAlerts()) {
    if (m.a.ok || resolveReviewed(cfg, 'ma', m.key, m.rk)) continue;   // ok: the server found it explained (2026-11-26); kept on the game's page
    if (m.gid === 'acct') {   // a new account linked to another (2026-12-22, newAccounts/)
      const c = m.key.slice(5), p = codes.get(c) || {};
      rows.flags.push(row({ cls: 'wrap', icon: whoHTML(p.emoji), title: p.name || m.a.name || c, sub: `${tx('adm_new_account', 'New account')} · ${shortDate(+obj(_newAcc[c]).at || m.at)}`, sub2: linkText(c),
        acts: [
          ...(personOfCode(c) ? [`<button type="button" class="adm-a" ${act(() => push({ k: 'person', key: personOfCode(c).key }))}>${esc(tx('adm_see', 'See'))}</button>`] : []),
          btn(tx('adm_keep', 'Dismiss'), () => setReviewed('ma', m.key, m.rk, true)),
        ],
      }));
      continue;
    }
    rows.flags.push(row({ cls: 'wrap',
      icon: whoHTML(''), title: m.a.name || '',
      sub: `${titleOfStats(m.gid)}${m.at ? ` · ${shortDate(m.at)}` : ''}`,
      sub2: hitText({ rule: String(m.rk).split('~')[0], v: m.a.v, lim: m.a.lim }),
      acts: [
        // An online-pairs alert (2026-11-02) opens that pair's page.
        ...(String(m.key).startsWith('pair~') ? [`<button type="button" class="adm-a" ${act(() => push({ k: 'pair', key: String(m.key).slice(5) }))}>${esc(tx('adm_see', 'See'))}</button>`] : []),
        // A play alert (2026-11-24, `<game>~<CODE>~<entry id>`): proven = voided automatically (Undo); suspicious = Void.
        ...((() => { const pp = String(m.key).split('~'); return pp.length === 3 && /^[0-9]{13}-[0-9]{1,4}$/.test(pp[2]) ? playVoidActs(cfg, pp[1], pp[0], pp[2]) : []; })()),
        btn(tx('adm_keep', 'Dismiss'), () => setReviewed('ma', m.key, m.rk, true)),
      ],
    }));
  }
  return rows;
}
const nowCount = (cfg) => { if (loading()) return 0; const r = nowRows(cfg); return r.flags.length + r.signin.length; };

// --- row builders -----------------------------------------------------------------------------------

/** A text button that runs a verified write. */
function btn(label, write, cls = '') {
  return `<button type="button" class="adm-a ${cls}" ${act(() => save(write))}>${esc(label)}</button>`;
}
/** The one row: [icon] title / sub / sub2 [value] [actions] [chevron]. `go` makes the whole row a button. */
function row({ icon = '', title = '', titleHTML = '', sub = '', sub2 = '', value = '', vcls = '', acts = [], go = null, tap = null, check = null, cls = '', q = '', extra = '' }) {
  const fn = go || tap;
  const tag = fn ? 'button' : 'div';
  const a = fn ? act(fn) : '';
  return `<${tag}${tag === 'button' ? ' type="button"' : ''} class="adm-r${icon ? ' i' : ''} ${cls}" ${a}${q ? ` data-q="${esc(q.toLowerCase())}"` : ''}${check !== null ? ` aria-pressed="${!!check}"` : ''}>
    ${extra}${icon}<div class="adm-tx"><div class="adm-t">${titleHTML || esc(title)}</div>${sub ? `<div class="adm-s">${esc(sub)}</div>` : ''}${sub2 ? `<div class="adm-s">${esc(sub2)}</div>` : ''}</div>
    ${value !== '' ? `<span class="adm-v ${vcls}">${esc(value)}</span>` : ''}${acts.join('')}
    ${check !== null ? `<span class="adm-ck">${check ? I.check : ''}</span>` : ''}${go ? `<span class="adm-cv">${I.chev}</span>` : ''}
  </${tag}>`;
}
const gh = (label, right = '', action = '') => `<div class="adm-gh"><span>${esc(label)}${right !== '' ? ` <b>${esc(right)}</b>` : ''}</span>${action}</div>`;
const grp = (rows, first = false) => (rows.length ? `<div class="adm-grp${first ? ' first' : ''}">${rows.join('')}</div>` : '');
const link = (label, tap, acts = []) => row({ titleHTML: `<span class="adm-link">${esc(label)}</span>`, tap, acts });
const more = (label, go) => row({ titleHTML: `<span class="adm-link">${esc(label)}</span>`, go });

// --- navigation --------------------------------------------------------------------------------------

const TABS = [
  { id: 'now', icon: I.now, label: () => tx('adm_tab_now', 'Now') },
  { id: 'games', icon: I.games, label: () => tx('adm_tab_games', 'Games') },
  { id: 'people', icon: I.people, label: () => tx('adm_tab_people', 'People') },
  { id: 'sent', icon: I.sent, label: () => tx('adm_tab_sent', 'Sent') },
];
const viewKey = (v) => JSON.stringify(v || { tab: _tab });
function push(v) { _scroll.set(viewKey(top()), scrollTop()); _stack.push(v); _edit = false; render({ fresh: true }); }
// The phone's back gesture (js/back-stack.js): one history entry per level (the tab 1, each pushed
// view one more, a sheet one more). The back button and Esc go through history: `back()`.
let _bs = null;
function back() { if (_bs) _bs.back(); else stepBack(1); }
function stepBack(n) {
  for (let i = 0; i < n && _host; i++) {
    if (_sheet) { _sheet = null; render(); continue; }
    if (_stack.length) { _stack.pop(); _edit = false; render(); continue; }
    closeAdmin();
  }
}
const top = () => (_stack.length ? _stack[_stack.length - 1] : null);
const scrollTop = () => { const m = _host && _host.querySelector('.adm-main'); return m ? m.scrollTop : 0; };
function setTab(id) {
  if (id === _tab && !_stack.length) return;
  _scroll.set(viewKey(top()), scrollTop());
  _tab = id; _stack = []; _edit = false;
  try { localStorage.setItem(TAB_KEY, id); } catch { /* memory only */ }
  render();
}

function closeAdmin() {
  if (_bs) { const bs = _bs; _bs = null; bs.close(); }
  if (_onKey) { document.removeEventListener('keydown', _onKey); _onKey = null; }
  if (_host) { _host.remove(); _host = null; }
  document.documentElement.classList.remove('adm-open');
}

/** Open the admin page. js/hub.js gates the button on isAdmin(); this is a screen, not a lock. */
/** Test seam (tools only): repaint the open page with these `players/` records. Never called by the app. */
export function __setPlayersForTest(p) { _players = p || {}; if (_host) render(); }
export async function openAdmin(opts = {}) {
  ensureCss();
  _backRoot = opts && typeof opts.backLabel === 'string' && opts.backLabel ? opts.backLabel : null;
  closeAdmin();
  const host = document.createElement('div');
  host.className = 'adm-page';
  host.setAttribute('role', 'dialog');
  host.setAttribute('aria-modal', 'true');
  host.setAttribute('aria-label', tx('adm_title', 'Admin controls'));
  document.body.appendChild(host);
  document.documentElement.classList.add('adm-open');
  _host = host;
  try { const s = localStorage.getItem(TAB_KEY); if (TABS.some((x) => x.id === s)) _tab = s; } catch { /* default */ }
  _stack = []; _sheet = null; _edit = false;
  host.addEventListener('click', onClick);
  host.addEventListener('input', onInput);
  _onKey = (e) => { if (e.key === 'Escape' && !_busy) back(); };
  document.addEventListener('keydown', _onKey);
  _bs = backStack(stepBack);
  // Paint at once from the cached config; the people-shaped parts fill in when the reads land.
  _players = null; _offline = false;
  render();
  const [fresh, players, bee, integ, signins, newAcc] = await Promise.all([refreshAdminConfig(), readPlayers(), readBee(), readIntegrity(),
    import('./signin-ask.js').then((m) => m.readAllWaiting()).catch(() => []), readNodes(['newAccounts'])]);
  _newAcc = obj(newAcc.newAccounts);
  _signins = Array.isArray(signins) ? signins : [];
  _players = players || {};
  _bee = bee || {};
  _integ = integ || {};
  _offline = !fresh;
  if (!_host || _busy) return;           // a save in flight repaints when it finishes
  render();
  if (_offline) toast(tx('adm_offline', 'Offline: last known settings. Changes need a connection.'), true);
}

function onClick(e) {
  const el = e.target.closest('[data-a]');
  if (!el || !_host || !_host.contains(el)) return;
  if (_busy) return;
  const fn = _acts[+el.dataset.a];
  if (fn) { e.preventDefault(); _tapped = el; fn(el); }
}
function onInput(e) {
  const box = e.target.closest('[data-filter]');
  if (!box) return;
  _filters.set(box.dataset.filter, String(e.target.value || ''));
  applyFilter(box.dataset.filter);
}
function applyFilter(sel) {
  const q = String(_filters.get(sel) || '').trim().toLowerCase();
  const root = _host && _host.querySelector(sel);
  if (!root) return;
  root.querySelectorAll('[data-q]').forEach((r) => { r.style.display = !q || r.dataset.q.includes(q) ? '' : 'none'; });
}

/** Run one verified write: the tapped row dims, the page repaints from the re-read, a toast says how it went. */
async function save(write, el) {
  if (_busy) return;
  _busy = true;
  _host.classList.add('adm-busy');
  const rowEl = _tapped && _tapped.closest ? _tapped.closest('.adm-r') : null;
  if (rowEl) rowEl.classList.add('adm-pending');
  let res;
  try { res = await write(); } catch (err) { res = { ok: false, error: String((err && err.message) || err) }; }
  _busy = false;
  if (!_host) return;
  _host.classList.remove('adm-busy');
  render();
  if (res && res.ok) toast(tx('adm_saved', 'Saved.'));
  else toast(tx('adm_save_failed', "Didn't save: {why}", { why: (res && res.error) || '?' }), true);
}

function toast(text, err = false) {
  const el = _host && _host.querySelector('.adm-toast');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('err', !!err);
  el.classList.add('on');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => { if (el) el.classList.remove('on'); }, err ? 6000 : 1800);
}

// --- render -----------------------------------------------------------------------------------------

function render({ fresh = false } = {}) {
  if (!_host) return;
  const cfg = readCachedConfig();
  const v = top();
  const oldKey = _host.dataset.view;
  const keep = !fresh && oldKey === viewKey(v) ? scrollTop() : null;
  _acts = [];
  _ident = _players ? buildIdentity(_players) : null;
  _agg = _players ? aggregatePlayers(_players, allCorrections(cfg)) : [];
  _aggRaw = _players ? aggregatePlayers(_players) : [];
  const view = renderView(cfg, v);
  const backLabel = !_stack.length ? (_backRoot || tx('adm_back_hub', 'Game Hub'))
    : _stack.length === 1 ? (TABS.find((x) => x.id === _tab) || TABS[0]).label() : (_stack[_stack.length - 2].title || '');
  if (v) v.title = view.title;
  const count = nowCount(cfg);
  const toastEl = _host.querySelector('.adm-toast');
  const toastState = toastEl ? { text: toastEl.textContent, cls: toastEl.className } : null;
  _host.innerHTML = `
    <div class="adm-nav">
      <button type="button" class="adm-nb" ${act(() => back())} aria-label="${esc(backLabel)}">${I.back}<span>${esc(backLabel)}</span></button>
      ${!_stack.length ? `<button type="button" class="adm-ni" ${act(() => { _sheet = { k: 'tools' }; render(); })} aria-label="${esc(tx('adm_this_phone', 'This phone'))}">${I.gear}</button>` : ''}
    </div>
    ${view.hero || `<h1 class="adm-lt">${esc(view.title)}</h1>`}
    <div class="adm-main">${view.body}</div>
    <nav class="adm-tabbar">${TABS.map((x) => `<button type="button" class="adm-tab" ${act(() => setTab(x.id))}${x.id === _tab ? ' aria-current="page"' : ''}>${x.icon}${esc(x.label())}${x.id === 'now' && count ? `<span class="adm-bdg">${count}</span>` : ''}</button>`).join('')}</nav>
    <div class="adm-toast" role="status" aria-live="polite"></div>
    ${_sheet ? renderSheet(cfg) : ''}`;
  _host.dataset.view = viewKey(v);
  _host.querySelectorAll('[data-filter]').forEach((box) => {
    const inp = box.querySelector('input');
    if (inp && _filters.has(box.dataset.filter)) { inp.value = _filters.get(box.dataset.filter); applyFilter(box.dataset.filter); }
  });
  if (toastState) { const el = _host.querySelector('.adm-toast'); el.textContent = toastState.text; el.className = toastState.cls; }
  const main = _host.querySelector('.adm-main');
  main.scrollTop = keep != null ? keep : (fresh ? 0 : (_scroll.get(viewKey(v)) || 0));
  if (_bs) _bs.sync(1 + _stack.length + (_sheet ? 1 : 0));
}

function renderView(cfg, v) {
  if (!v) {
    if (_tab === 'games') return gamesTab(cfg);
    if (_tab === 'people') return peopleTab(cfg);
    if (_tab === 'sent') return sentTab();
    return nowTab(cfg);
  }
  switch (v.k) {
    case 'game': return gamePage(cfg, v.hub);
    case 'who': return whoPage(cfg, v.hub);
    case 'machine': return machinePage(cfg, v.board);
    case 'course': return coursePage(cfg, v.id);
    case 'players': return playersPage(cfg, v.sid);
    case 'gplayer': return gamePlayerPage(cfg, v.sid, v.key);
    case 'person': return personPage(cfg, v.key);
    case 'testerfor': return testerForPage(cfg, v.key);
    case 'allgames': return allGamesPage(cfg, v.key);
    case 'ann': return annPage(v.id);
    case 'nd': return ndPage(v.id);
    case 'hm': return hmPage(v.id);
    case 'pairs': return pairsPage();
    case 'pair': return pairPage(v.key);
    case 'baplay': return baPlayPage(v.code, v.id, v.key);
    default: return nowTab(cfg);
  }
}
const waitBody = () => `<p class="adm-empty">${esc(tx('adm_loading', 'Loading...'))}</p>`;

// --- Now ----------------------------------------------------------------------------------------------

function nowTab(cfg) {
  const title = tx('adm_tab_now', 'Now');
  if (loading()) return { title, body: waitBody() };
  const r = nowRows(cfg);
  const fresh = newAccountRows(cfg);
  if (!r.flags.length && !fresh.length && !r.signin.length) return { title, body: `<p class="adm-empty">${esc(tx('adm_now_empty', 'Nothing needs you.'))}</p>` };
  // Who saw it: each waiting row shown here is stamped once per open of this page.
  for (const s0 of _signins) {
    const k = `${s0.code}/${s0.id}`;
    if (_signinSeen.has(k)) continue;
    _signinSeen.add(k);
    import('./signin-ask.js').then((m) => m.noteSeen(s0.code, s0.id)).catch(() => {});
  }
  return { title, body: (r.signin.length ? gh(tx('adm_signin_wait', 'Waiting to sign in'), r.signin.length) + grp(r.signin) : '')
    + (r.flags.length ? gh(tx('adm_flags', 'Flags'), r.flags.length) + grp(r.flags) : '')
    + (fresh.length ? gh(tx('adm_new_accounts', 'New accounts'), fresh.length) + grp(fresh) : '') };
}

// --- Games --------------------------------------------------------------------------------------------

/** Open flags per stats id (what Now lists), for the tiles' badges. */
function openFlagsBySid(cfg) {
  const n = {};
  if (loading()) return n;
  const add = (sid) => { n[sid] = (n[sid] || 0) + 1; };
  for (const b of beeFlags(cfg)) if (b.stands && !resolveReviewed(cfg, 'bee', b.bk, b.code)) add('spellingbee');
  for (const f of integFlags(cfg)) if (!f.hand && f.list.length && !resolveReviewed(cfg, 'iv', f.id, f.gid)) add(f.gid);
  for (const m of matchAlerts()) if (!m.a.ok && !resolveReviewed(cfg, 'ma', m.key, m.rk)) add(m.gid);
  return n;
}
function gamesTab(cfg) {
  const all = GAMES.slice().sort((a, b) => titleText(a).localeCompare(titleText(b)));
  const flags = openFlagsBySid(cfg);
  const tile = (g, hid) => {
    const sid = statsOf(g.id);
    const testers = hid ? gameAllowList(cfg, g.id).length : 0;
    const f = sid ? flags[sid] || 0 : 0;
    return `<button type="button" class="adm-tile${hid ? ' hid' : ''}" ${act(() => push({ k: 'game', hub: g.id }))}>${esc(titleText(g))}${
      f ? `<span class="adm-bdg f" aria-label="${f} flags">${f}</span>` : testers ? `<span class="adm-bdg" aria-label="${testers} testers">${testers}</span>` : ''}</button>`;
  };
  const hidden = all.filter((g) => !isLiveGame(cfg, g));
  const live = all.filter((g) => isLiveGame(cfg, g));
  return { title: tx('adm_tab_games', 'Games'), body:
    (hidden.length ? gh(tx('adm_testing', 'Admin only'), hidden.length) + `<div class="adm-grid">${hidden.map((g) => tile(g, true)).join('')}</div>` : '')
    + gh(tx('adm_live', 'Live'), live.length) + `<div class="adm-grid">${live.map((g) => tile(g, false)).join('')}</div>` };
}

function whoValue(cfg, g) { return isLiveGame(cfg, g) ? tx('adm_everyone', 'Everyone') : tx('adm_testers_opt', 'Admin and testers'); }

function gamePage(cfg, hubId) {
  const g = hubGame(hubId);
  if (!g) return { title: hubId, body: '' };
  const sid = statsOf(hubId);
  const live = isLiveGame(cfg, g);
  let body = grp([row({ title: (tx('adm_who', 'Who sees it')), value: whoValue(cfg, g), go: () => push({ k: 'who', hub: hubId }) })], true);
  if (!live) body += testersHTML(cfg, g);
  if (hubId === 'skeeball') {
    body += gh(tx('adm_machines', 'Machines'), BOARDS.length) + grp(BOARDS.map((b) => {
      if (b.id === DEFAULT_BOARD) return row({ title: (b.name), value: tx('adm_machine_first', 'Always open') });
      const mode = resolveBoardMode(cfg, b.id, !!b.adminOnly);
      return row({ title: (b.name), value: modeLabel(mode), go: () => push({ k: 'machine', board: b.id }) });
    }));
  }
  if (hubId === 'golf') {
    const ids = golfTestCourses(cfg);
    if (ids.length) {
      body += gh(tx('adm_courses_admin', 'Admin-only courses'), ids.length) + grp(ids.map((id) => {
        const n = courseAllowList(cfg, id).length;
        return row({ title: golfCourseName(id), value: n ? String(n) : '', go: () => push({ k: 'course', id }) });
      }));
    }
  }
  if (!sid) return { title: titleText(g), body };
  if (loading()) return { title: titleText(g), body: body + waitBody() };
  const flagged = flaggedRows(cfg, sid);
  if (flagged.length) body += gh(tx('adm_flagged', 'Flagged'), flagged.length) + grp(flagged);
  const alerts = alertRows(cfg, sid);
  if (alerts.length) body += gh(tx('adm_alerts', 'Alerts'), alerts.length) + grp(alerts);
  const players = (_agg || []).filter((p) => playsIn(p, sid) > 0 && !isHiddenName(p.name)).sort((a, b) => playsIn(b, sid) - playsIn(a, sid));
  if (sid === 'battlearena' && players.length) body += baUnlocksAllHTML(players);
  if (players.length) {
    body += gh(tx('adm_players', 'Players'), players.length)
      + grp(players.slice(0, 6).map((p) => playerInGameRow(cfg, p, sid))
        .concat(players.length > 6 ? [more(tx('adm_all_players', 'All {n} players', { n: players.length }), () => push({ k: 'players', sid }))] : []));
  }
  return { title: titleText(g), body };
}
const modeLabel = (m) => (m === 'open' ? tx('adm_mode_open', 'Open') : m === 'testing' ? tx('adm_mode_testing', 'Testing') : tx('adm_mode_unlockable', 'Unlockable'));

function playerInGameRow(cfg, p, sid) {
  const g = obj(obj(p.games)[sid]);
  const played = playsIn(p, sid), won = +(obj(g.total).won) || 0;
  const sub = SOLO.has(sid) ? tx('adm_played', '{p} played', { p: fmt(played) }) : tx('adm_played_won', '{p} played · {w} won', { p: fmt(played), w: fmt(won) });
  const v = voidsOf(cfg, p.key)[sid];
  return row({ icon: whoHTML(p.emoji), title: (p.name), sub, value: v ? v.label : '', vcls: 'x', go: () => push({ k: 'gplayer', sid, key: p.key }) });
}
function playersPage(cfg, sid) {
  const title = tx('adm_players', 'Players');
  if (loading()) return { title, body: waitBody() };
  const players = (_agg || []).filter((p) => playsIn(p, sid) > 0 && !isHiddenName(p.name)).sort((a, b) => playsIn(b, sid) - playsIn(a, sid));
  return { title: `${titleOfStats(sid)}: ${title}`, body: grp(players.map((p) => playerInGameRow(cfg, p, sid)), true) };
}

/** The Testers group of a hidden game (or, with `course`, of an admin-only golf course): picked
 *  people, Edit to remove, Add testers to pick. */
function testersHTML(cfg, g, course = null) {
  const codes = course ? courseAllowList(cfg, course) : gameAllowList(cfg, g.id);
  const people = codesSeen();
  const off = (c) => (course ? setCourseAllowed(course, c, false) : setGameAllowed(g.id, c, false));
  const rows = codes.map((c) => {
    const p = people.get(c) || { name: c, emoji: '' };
    return row({ icon: whoHTML(p.emoji), title: (p.name), value: '', acts: [`<span class="adm-code">${esc(c)}</span>`],
      extra: _edit ? `<button type="button" class="adm-rm" ${act(() => save(() => off(c)))} aria-label="${esc(tx('adm_remove', 'Remove'))}">${I.minus}</button>` : '' });
  });
  rows.push(row({ icon: `<span class="adm-pl">${I.plus}</span>`, titleHTML: `<span class="adm-link">${esc(tx('adm_add_testers', 'Add testers'))}</span>`, go: () => { _filters.delete('#adm-pick'); _sheet = { k: 'pick', hub: g.id, course }; render(); } }));
  const edit = codes.length ? `<button type="button" class="adm-ga" ${act(() => { _edit = !_edit; render(); })}>${esc(_edit ? tx('adm_done', 'Done') : tx('adm_edit', 'Edit'))}</button>` : '';
  return gh(tx('adm_testers', 'Testers'), codes.length, edit) + grp(rows);
}

// GOLF COURSE TESTERS (2026-12-05, Matt: "I can't add anyone as a fresh pond tester. I want to challenge
// Joe"). An admin-only course = in golf's COURSE_ADMIN_ONLY_BY_DEFAULT with no override, or overridden
// to testing. A tester sees it in golf and in a challenge with someone who may play it.
const GOLF_COURSE_NAMES = { pinevalley: 'Pine Valley', bayclub: 'Bay Club', freshpond: 'Fresh Pond', worcester: 'Worcester CC', heritage: 'Heritage CC' };
const golfCourseName = (id) => GOLF_COURSE_NAMES[id] || id;
function golfTestCourses(cfg) {
  const ids = new Set(Object.keys(COURSE_ADMIN_ONLY_BY_DEFAULT).filter((id) => COURSE_ADMIN_ONLY_BY_DEFAULT[id] === true));
  const courses = (cfg && cfg.golf && cfg.golf.courses) || {};
  for (const id of Object.keys(courses)) ids.add(id);
  return [...ids].filter((id) => {
    const o = courseTestingOverride(cfg, id);
    return o == null ? COURSE_ADMIN_ONLY_BY_DEFAULT[id] === true : o === true;
  }).sort((a, b) => golfCourseName(a).localeCompare(golfCourseName(b)));
}
function coursePage(cfg, id) {
  const g = hubGame('golf');
  return { title: golfCourseName(id), body: g ? testersHTML(cfg, g, id) : '' };
}

function whoPage(cfg, hubId) {
  const g = hubGame(hubId);
  const live = g ? isLiveGame(cfg, g) : true;
  return { title: tx('adm_who', 'Who sees it'), body: grp([
    row({ title: tx('adm_everyone', 'Everyone'), check: live, tap: () => (live ? back() : save(() => setGameLive(hubId, true))) }),
    row({ title: tx('adm_testers_opt', 'Admin and testers'), check: !live, tap: () => (!live ? back() : save(() => setGameLive(hubId, false))) }),
  ], true) };
}
function machinePage(cfg, boardId) {
  const b = boardById(boardId);
  const mode = resolveBoardMode(cfg, boardId, !!(b && b.adminOnly));
  const opt = (m) => row({ title: modeLabel(m), check: mode === m, tap: () => (mode === m ? back() : save(() => setBoardMode(boardId, m))) });
  return { title: b ? b.name : boardId, body: grp(['open', 'unlockable', 'testing'].map(opt), true) };
}

/** Everything voided or flagged in one game, each with its one action. */
function flaggedRows(cfg, sid) {
  const rows = [];
  const codes = codesSeen();
  if (sid === 'spellingbee') {
    for (const b of beeFlags(cfg)) {
      const p = codes.get(b.code) || {};
      rows.push(row({ cls: 'wrap', icon: whoHTML(p.emoji), title: (p.name || b.f.name || b.code),
        sub: `${shortDate(b.at)} ${langOf(b.bk)} · ${b.voided ? tx('adm_voided', 'Voided') : b.stands ? tx('adm_counts', 'Counts') : tx('adm_retired', 'Counts · rule retired')}`,
        sub2: b.f.summary || '',
        acts: !b.stands ? [] : [b.voided ? btn(tx('adm_undo', 'Undo'), () => setBeeUndone(b.bk, b.code, true)) : btn(tx('adm_void', 'Void'), () => setBeeUndone(b.bk, b.code, false), 'x')] }));
    }
    for (const v of Object.values(VOIDED_MATCHES.spellingbee || {})) {
      const p = codes.get(v.winner) || {};
      rows.push(row({ icon: whoHTML(p.emoji), title: (p.name || v.winner), sub: `${ymdDate(v.day)} · ${tx('adm_voided', 'Voided')} · ${tx('adm_bee_manual', 'by hand')}` }));
    }
  }
  for (const f of integFlags(cfg)) {
    if (f.gid !== sid) continue;
    rows.push(row({ cls: 'wrap', icon: whoHTML(recEmoji(f.id)), title: (recName(f.id, (f.list[0] || {}).name)),
      sub: `${f.at ? `${shortDate(f.at)} · ` : ''}${f.voided ? tx('adm_voided', 'Voided') : tx('adm_counts', 'Counts')}${f.hand ? ` · ${tx('adm_bee_manual', 'by hand')}` : ''}`,
      sub2: f.list.length ? f.list.map((x) => hitText(x)).join('; ') : String(obj(HAND_VOIDS[f.id])[sid] || ''),
      acts: [f.voided ? btn(tx('adm_undo', 'Undo'), () => setIntegrityVoided(f.id, sid, false)) : btn(tx('adm_void', 'Void'), () => setIntegrityVoided(f.id, sid, true), 'x')] }));
  }
  if (sid === 'skeeball') {
    for (const p of _agg || []) {
      const ids = idsOf(p.key);
      for (const b of BOARDS) {
        const voidIds = ids.filter((id) => correctionFor(resolveBoardCorrections(cfg, id) || {}, b.id));
        if (!voidIds.length) continue;
        const raw = obj(obj(obj(obj(obj(rawByKey(p.key)).games).skeeball).sk).boards)[b.id] || {};
        rows.push(row({ icon: whoHTML(p.emoji), title: (p.name), sub: `${b.name} · ${tx('adm_raw', 'raw {plays} plays, {points} pts', { plays: fmt(raw.plays), points: fmt(raw.points) })}`,
          acts: [btn(tx('adm_undo', 'Undo'), skeeVoid(p.key, b.id, true))] }));
      }
    }
  }
  if (sid === 'holdem') {
    for (const p of _agg || []) {
      if (!idsOf(p.key).some((id) => resolveHoldemCorrection(cfg, id))) continue;
      const raw = obj(obj(obj(rawByKey(p.key)).games).holdem).hb;
      rows.push(row({ icon: whoHTML(p.emoji), title: (p.name), sub: `${tx('adm_bankroll', 'Bankroll')} · ${tx('adm_raw_bank', 'raw {bank}', { bank: '$' + fmt(holdemBalance(raw || {})) })}`,
        acts: [btn(tx('adm_undo', 'Undo'), holdemVoid(p.key, true))] }));
    }
  }
  return rows;
}
function alertRows(cfg, sid) {
  const rows = [];
  for (const m of matchAlerts()) {
    if (m.gid !== sid) continue;
    rows.push(row({ cls: 'wrap', icon: whoHTML(''), title: (m.a.name || ''), sub: shortDate(m.at), sub2: hitText({ rule: String(m.rk).split('~')[0], v: m.a.v, lim: m.a.lim }) }));
  }
  if (sid === 'spellingbee') {
    const codes = codesSeen();
    for (const [bk, byCode] of Object.entries(obj(_bee.alerts))) {
      for (const [key, a] of Object.entries(obj(byCode))) {
        // `<CODE>~zone` (2026-10-29): the phone's time zone moved during that puzzle (functions/bee.js checkZone).
        const code = String(key).split('~')[0];
        const p = codes.get(code) || {};
        const note = obj(a).zone
          ? `UTC ${String(obj(a).zone).split(',').map((z) => { const h = -Number(z) / 60; return (h >= 0 ? '+' : '') + h; }).join(' / ')}`
          : `${tx('adm_log_gap', 'log gap')} ${(obj(a).words | 0)} / ${(obj(a).logged | 0)}`;
        rows.push(row({ icon: whoHTML(p.emoji), title: (p.name || obj(a).name || code),
          sub: `${shortDate(obj(a).at)} ${langOf(bk)} · ${note}` }));
      }
    }
  }
  return rows;
}

/** Skeeball: void one machine for a person on EVERY device they play on (a void on one record would be
 *  undone by their other phone's next sync), or undo it. */
const skeeVoid = (key, boardId, undo) => async () => {
  let last = { ok: true };
  for (const id of idsOf(key)) {
    const raw = obj(obj(obj(obj(obj((_players[id] || {}).stats).games).skeeball).sk).boards);
    if (!undo && !raw[boardId]) continue;
    if (undo && !correctionFor(resolveBoardCorrections(readCachedConfig(), id) || {}, boardId)) continue;
    last = await setSkeeballCorrection(id, boardId, undo ? null : snapshotOf(raw[boardId], dayKey(Date.now())), undo ? '' : 'broken board');
    if (!last.ok) return last;
  }
  return last;
};
/** Hold'em: void a person's bankroll on every device that holds a ledger, or undo it. */
const holdemVoid = (key, undo) => async () => {
  let last = { ok: true };
  for (const id of idsOf(key)) {
    const hb = obj(obj(obj((_players[id] || {}).stats).games).holdem).hb;
    if (undo ? !resolveHoldemCorrection(readCachedConfig(), id) : !hb) continue;
    last = await setHoldemCorrection(id, undo ? null : holdemSnapshotOf(hb), undo ? '' : 'admin void');
    if (!last.ok) return last;
  }
  return last;
};
/** Integrity: void one game on every record of a person that has played it, or undo every void on it. */
const gameVoid = (key, sid, voided) => async () => {
  let last = { ok: true };
  const flags = obj(_integ.flags);
  for (const id of idsOf(key)) {
    const g = obj(obj(obj((_players[id] || {}).stats).games)[sid]);
    const has = (+(obj(g.total).played) || 0) > 0;
    const now = isVoided(flags, readCachedConfig(), id, sid);
    if (voided ? (!has || now) : !now) continue;
    last = await setIntegrityVoided(id, sid, voided);
    if (!last.ok) return last;
  }
  return last;
};

/** Every game a person has a void in: { <sid>: { label } }. */
function voidsOf(cfg, key) {
  const out = {};
  const ids = idsOf(key);
  const flags = obj(_integ.flags);
  const machines = ALL_BOARDS.filter((b) => ids.some((id) => correctionFor(resolveBoardCorrections(cfg, id) || {}, b.id))).length;
  if (machines) out.skeeball = { label: machines === 1 ? tx('adm_1_machine', '1 machine') : tx('adm_n_machines', '{n} machines', { n: machines }) };
  if (ids.some((id) => resolveHoldemCorrection(cfg, id))) out.holdem = { label: tx('adm_bankroll', 'Bankroll') };
  const p = personByKey(key);
  const code = p && (p.playerId || '').toUpperCase();
  if (code) {
    // one per DAY and language: a day voided by the server AND by hand is still one day
    const days = new Set();
    for (const b of beeFlags(cfg)) if (b.code === code && b.voided) days.add(`${dayKey(b.at)}|${langOf(b.bk)}`);
    for (const v of Object.values(VOIDED_MATCHES.spellingbee || {})) {
      if (v.winner === code) days.add(`${v.day}|${langOf(String(v.puzzle || '').replace(/:/g, '-'))}`);
    }
    if (days.size) out.spellingbee = { label: days.size === 1 ? tx('adm_1_day', '1 day') : tx('adm_n_days', '{n} days', { n: days.size }) };
  }
  for (const id of ids) {
    const games = new Set([...Object.keys(obj(flags[id])), ...Object.keys(obj(HAND_VOIDS[id])), ...Object.keys(obj(obj(obj(cfg.integrity).void)[id]))]);
    for (const gid of games) if (!out[gid] && !ARCHIVED_GAMES.includes(gid) && isVoided(flags, cfg, id, gid)) out[gid] = { label: tx('adm_voided', 'Voided') };
  }
  return out;
}

/** A person's page in one game: their numbers, that game's voids for them, and the plays logged since Oct 28. */
function gamePlayerPage(cfg, sid, key) {
  const p = personByKey(key);
  if (!p) return { title: titleOfStats(sid), body: waitBody() };
  const g = obj(obj(p.games)[sid]);
  const tot = obj(g.total);
  let body = grp([
    row({ title: (tx('adm_played_l', 'Played')), value: fmt(tot.played) }),
    ...(SOLO.has(sid) ? [] : [row({ title: (tx('adm_won_l', 'Won')), value: fmt(tot.won) })]),
    ...(sid === 'skeeball' ? [] : Object.entries(obj(g.byDiff)).filter(([, d]) => (+obj(d).played || 0) > 0)
      .sort(([a], [b]) => lvRank(a) - lvRank(b))
      .map(([k, d]) => row({ title: diffLabel(k), value: SOLO.has(sid) ? fmt(d.played) : `${fmt(d.won)} / ${fmt(d.played)}` }))),
  ], true);
  body += adjustHTML(cfg, p, sid);   // Matt, 2026-11-09: numbers, Adjust, then the voids, then the plays
  if (sid === 'skeeball') {
    const ids = idsOf(key);
    const shown = obj(obj(g.sk).boards);
    const raw = obj(obj(obj(obj(obj(rawByKey(key)).games).skeeball).sk).boards);
    const rows = BOARDS.filter((b) => (raw[b.id] || {}).plays).map((b) => {
      const isVoid = ids.some((id) => correctionFor(resolveBoardCorrections(cfg, id) || {}, b.id));
      const s = shown[b.id] || {}, r = raw[b.id] || {};
      return row({ title: (b.name),
        sub: isVoid ? `${tx('adm_voided', 'Voided')} · ${tx('adm_raw', 'raw {plays} plays, {points} pts', { plays: fmt(r.plays), points: fmt(r.points) })}`
          : tx('adm_sk_line', '{plays} plays · best {best} · {points} pts', { plays: fmt(s.plays), best: fmt(s.best), points: fmt(s.points) }),
        acts: [isVoid ? btn(tx('adm_undo', 'Undo'), skeeVoid(key, b.id, true)) : btn(tx('adm_void', 'Void'), skeeVoid(key, b.id, false), 'x')] });
    });
    if (rows.length) body += gh(tx('adm_machines', 'Machines')) + grp(rows);
  }
  if (sid === 'holdem') {
    const raw = obj(obj(obj(rawByKey(key)).games).holdem).hb;
    if (raw && ((raw.entries | 0) || (raw.grants | 0))) {
      const voided = idsOf(key).some((id) => resolveHoldemCorrection(cfg, id));
      const hb = obj(g.hb);
      body += gh(tx('adm_bankroll', 'Bankroll')) + grp([row({ title: '$' + fmt(holdemBalance(hb)),
        sub: voided ? `${tx('adm_voided', 'Voided')} · ${tx('adm_raw_bank', 'raw {bank}', { bank: '$' + fmt(holdemBalance(raw)) })}` : '',
        acts: [voided ? btn(tx('adm_undo', 'Undo'), holdemVoid(key, true)) : btn(tx('adm_void', 'Void'), holdemVoid(key, false), 'x')] })]);
    }
  }
  if (sid === 'spellingbee') {
    const code = (p.playerId || '').toUpperCase();
    const rows = beeFlags(cfg).filter((b) => b.code === code).map((b) => row({
      title: (`${shortDate(b.at)} ${langOf(b.bk)}`), sub: b.voided ? tx('adm_voided', 'Voided') : b.stands ? tx('adm_counts', 'Counts') : tx('adm_retired', 'Counts · rule retired'), sub2: b.f.summary || '',
      acts: !b.stands ? [] : [b.voided ? btn(tx('adm_undo', 'Undo'), () => setBeeUndone(b.bk, b.code, true)) : btn(tx('adm_void', 'Void'), () => setBeeUndone(b.bk, b.code, false), 'x')] }));
    if (rows.length) body += gh(tx('adm_flagged', 'Flagged'), rows.length) + grp(rows);
  } else if (sid !== 'skeeball' && sid !== 'holdem') {
    const flags = obj(_integ.flags);
    const voided = idsOf(key).some((id) => isVoided(flags, cfg, id, sid));
    body += gh(tx('adm_whole_game', 'Whole game')) + grp([row({
      title: (voided ? tx('adm_voided', 'Voided') : tx('adm_counts', 'Counts')),
      acts: [voided ? btn(tx('adm_undo', 'Undo'), gameVoid(key, sid, false)) : btn(tx('adm_void', 'Void'), gameVoid(key, sid, true), 'x')] })]);
  }
  if (sid === 'battlearena') body += baPersonHTML(key, g);
  body += playsHTML(p, sid, key, cfg);
  return { title: p.name, body };
}

/** Levels in play order: Easy, Medium, Hard, Expert, then Online (Matt, 2026-11-09: Medium above Hard). */
const LV_ORDER = ['easy', 'beginner', 'medium', 'normal', 'intermediate', 'hard', 'pro', 'expert', 'mp'];
const lvRank = (k) => (LV_ORDER.indexOf(k) + 1) || 99;
/** Game types Adjust can file a result as (Matt, 2026-11-09: "an option to choose what game you're adjusting"): the
 *  options that change a game's points or its level, as the byMode key part the game itself saves. Standard = no type. */
const ADJ_TYPES = {
  flicksoccer: [['goals=1', 'First to 1'], ['goals=2', 'First to 2'], ['goals=3', 'First to 3']],
  eightball: [['racks=1', '1 rack'], ['racks=3', '3 racks'], ['game=ct', 'Cutthroat']],
  cuppong: [['rr=inf', 'Unlimited reracks'], ['rr=0', 'No reracks']],
  darts: [['kind=201', '201'], ['kind=101', '101'], ['kind=cricket-order', 'Cricket in order']],
  dominoes: [['to=150', 'To 150'], ['to=500', 'To 500']],
  boggle: [['min=2', '2 minutes']],
  hoops4: [['one=0', 'Until you score']],
  dotsboxes: [['size=large', 'Large']],
  battleship: [['size=quick', 'Quick']],
};
/** ADJUST (Matt, 2026-11-08): add or take away wins and losses per level, read time only
 *  (adminConfig/v1/corrections/adjust, js/stats-corrections.js adjustGame / adjustModesGame). The numbers above
 *  already include it. With a game type picked, the result is filed as that type (its points and level follow). */
function adjustHTML(cfg, p, sid) {
  const code = (p.playerId || '').toUpperCase();
  if (!code || SOLO.has(sid)) return '';
  const types = ADJ_TYPES[sid] || [];
  const type = types.some(([k]) => k === _adjType.get(sid)) ? _adjType.get(sid) : '';
  const adj = obj(obj(obj(obj(cfg).corrections).adjust)[code])[sid];
  const levels = new Set([...Object.keys(obj(obj(obj(p.games)[sid]).byDiff)), ...Object.keys(obj(adj)).map((k) => k.split('~')[0]), ...((FULL_LEVEL_GAMES[sid] || {}).ladder || [])]);
  const lv = [...levels].filter((k) => /^[A-Za-z0-9_-]{1,24}$/.test(k)).sort((a, b) => lvRank(a) - lvRank(b));
  const sign = (n) => (n > 0 ? `+${n}` : String(n));
  const typeRows = !types.length ? [] : [['', tx('adm_adj_standard', 'Standard')], ...types].map(([k, label]) => row({
    title: label, check: k === type, tap: () => { _adjType.set(sid, k); render(); } }));
  const rows = lv.map((k) => {
    const slot = type ? `${k}~${type}` : k;
    const a = resolveAdjust(cfg, code, sid, slot);
    const sub = a.won || a.lost ? `${tx('adm_won_l', 'Won')} ${sign(a.won)} · ${tx('adm_lost_l', 'Lost')} ${sign(a.lost)}` : '';
    const put = (dw, dl) => (type ? () => setAdjustMode(code, sid, k, type, dw, dl) : () => setAdjust(code, sid, k, dw, dl));
    return row({ title: diffLabel(k), sub, acts: [
      btn(tx('adm_adj_w_minus', 'W −'), put(-1, 0)),
      btn(tx('adm_adj_w_plus', 'W +'), put(1, 0)),
      btn(tx('adm_adj_l_minus', 'L −'), put(0, -1)),
      btn(tx('adm_adj_l_plus', 'L +'), put(0, 1)),
    ] });
  });
  if (!rows.length) return '';
  return gh(tx('adm_adjust', 'Adjust')) + (typeRows.length ? grp(typeRows) + '<div style="height:14px"></div>' : '') + grp(rows);
}

/** A difficulty bucket's name: the stored id, readable (ids stay canonical; only the label changes). */
function diffLabel(k) {
  const fixed = { mp: tx('adm_d_mp', 'Online'), ai: tx('adm_d_ai', 'vs computer'), en: 'EN', es: 'ES' };
  return fixed[k] || String(k).replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/** One play-log entry's recorder arguments, in a few words: [true, {guesses: 1}] -> "won · guesses 1". */
function argsText(a) {
  let v;
  try { v = JSON.parse(a); } catch { return String(a || ''); }
  const part = (x) => {
    if (x === true) return tx('adm_won_w', 'won');
    if (x === false) return tx('adm_lost_w', 'lost');
    if (x == null) return '';
    if (typeof x === 'object') return Object.entries(x).filter(([, y]) => y != null && y !== '' && typeof y !== 'object').map(([k, y]) => `${k} ${y}`).join(' · ');
    return String(x);
  };
  return (Array.isArray(v) ? v : [v]).map(part).filter(Boolean).join(' · ').slice(0, 120);
}
/** One play's void state (2026-11-24, js/play-voids.js): { voided, auto, decided } from Matt's decision and a proven alert. */
function playVoidState(cfg, code, sid, id) {
  const al = obj(obj(_integ && _integ.alerts)[`${sid}~${code}~${id}`]);
  const auto = Object.values(al).some((a) => a && a.proven === true && !a.ok);   // ok: the server found it explained
  const dec = resolvePlayDecision(cfg, code, id);
  return { voided: isPlayVoided(dec, auto), auto, decided: !!dec, rules: Object.keys(al).map((k) => k.split('~')[0]) };
}
function playVoidActs(cfg, code, sid, id) {
  const st = playVoidState(cfg, code, sid, id);
  return st.voided ? [btn(tx('adm_undo', 'Undo'), () => setPlayVoided(code, id, sid, false))]
    : [btn(tx('adm_void', 'Void'), () => setPlayVoided(code, id, sid, true), 'x')];
}
function playsHTML(p, sid, key, cfg) {
  const code = (p.playerId || '').toUpperCase();
  if (!code) return '';
  const got = _plays.get(code);
  const head = gh(tx('adm_plays', 'Plays'), tx('adm_since_log', 'since Oct 28'));
  if (!got) return head + grp([more(tx('adm_show_plays', 'Show plays'), () => readPlays(code))]);
  if (got === 'loading') return head + waitBody();
  if (got === 'error') return head + grp([more(tx('adm_retry', 'Try again'), () => readPlays(code))]);
  const mine = got.filter((x) => x.g === sid && x.f);
  if (!mine.length) return head + `<p class="adm-empty">${esc(tx('adm_no_plays', 'No plays logged.'))}</p>`;
  if (sid === 'battlearena') return head + grp(mine.slice(0, 60).map((x) => { const d = baX(x); return row({ cls: 'wrap', title: when(+x.t), sub: d ? baPlayLine(d) : argsText(x.a), sub2: d ? baPlayLine2(d) : '', go: d ? () => push({ k: 'baplay', code, id: x.id, key }) : null }); }));
  // Every play can be voided on its own (2026-11-24, Matt: "We MUST be able to identify and void games and rounds").
  return head + grp(mine.slice(0, 60).map((x) => { const st = playVoidState(cfg, code, sid, x.id);
    return row({ title: (when(+x.t)), sub: argsText(x.a), sub2: st.voided ? `${tx('adm_voided_one', 'Voided')}${st.auto && !st.decided ? ` · ${tx('adm_auto', 'automatically')}` : ''}${st.rules.length ? ` · ${st.rules.join(', ')}` : ''}` : (st.rules.length ? st.rules.join(', ') : ''),
      acts: playVoidActs(cfg, code, sid, x.id) }); }));
}

// --- Battle Arena: unlocks, teams and every match (2026-11-23, Matt: "Make sure I can see what characters people have
// unlocked ... Make sure we know what monsters he's using and how he's playing and everything"). Read only. Unlocks are
// DERIVED from each PHONE's own wins (the game reads its own store), so a person with two phones is shown per phone.
// A match's whole story is the play log's private `x` (seed, both teams, who opened, every move with its time); the
// match page replays it on the game's own engine for specials, evolutions, extra moves, damage and turn by turn.
const baNames = (ids) => (Array.isArray(ids) ? ids.map((id) => baName(id) || id).join(' + ') : '');
function baUnlockInfo(won) {
  const have = baUnlocked(won);
  const next = BA_MONSTERS.filter((m) => m.unlock && won < m.unlock).sort((a, b) => a.unlock - b.unlock)[0] || null;
  return { have, next };
}
function baPhones(key) {
  return idsOf(key).map((id) => {
    const rec = obj(_players[id]);
    const g = obj(carriedGame(obj(rec.stats), 'battlearena'));
    return { id, build: obj(rec.device).build || '', played: +obj(g.total).played || 0, won: +obj(g.total).won || 0 };
  }).filter((d) => d.played > 0);
}
/** Every monster, one row each: unlocked, or the wins it opens at (and how many to go). */
function baMonsterRows(won) {
  const have = new Set(baUnlocked(won));
  return BA_MONSTERS.map((m) => row({ title: m.name,
    value: have.has(m.id) ? tx('adm_ba_open', 'Unlocked') : tx('adm_ba_at', 'at {n} wins', { n: m.unlock }),
    vcls: have.has(m.id) ? '' : 'x', sub: have.has(m.id) ? '' : tx('adm_ba_to_go', '{k} to go', { k: m.unlock - won }) }));
}
function baPersonHTML(key, g) {
  let out = '';
  const phones = baPhones(key);
  phones.forEach((d, i) => {
    const label = phones.length > 1 ? `${tx('adm_ba_unlocked', 'Monsters unlocked')} · ${tx('adm_ba_phone', 'phone {i}', { i: i + 1 })}${d.build ? ` (${d.build})` : ''}` : tx('adm_ba_unlocked', 'Monsters unlocked');
    out += gh(label, `${baUnlocked(d.won).length} / ${BA_MONSTERS.length} · ${tx('adm_ba_wins', '{w} wins', { w: fmt(d.won) })}`) + grp(baMonsterRows(d.won));
  });
  const tally = new Map();
  for (const [k, byDiff] of Object.entries(obj(g.byMode))) {
    const m = {};
    for (const part of String(k).split('|')) { const i = part.indexOf('='); if (i > 0) m[part.slice(0, i)] = part.slice(i + 1); }
    if (!m.t1) continue;
    const label = baNames([m.t1, m.t2].filter(Boolean));
    const t = tally.get(label) || { p: 0, w: 0 };
    for (const d of Object.values(obj(byDiff))) { t.p += +obj(d).played || 0; t.w += +obj(d).won || 0; }
    tally.set(label, t);
  }
  const teams = [...tally.entries()].filter(([, t]) => t.p > 0).sort((a, b) => b[1].p - a[1].p || b[1].w - a[1].w);
  if (teams.length) out += gh(tx('adm_ba_teams', 'Teams used'), teams.length) + grp(teams.map(([label, t]) => row({ title: label, value: `${fmt(t.w)} / ${fmt(t.p)}`, sub: tx('adm_ba_won_of', '{w} won of {p}', { w: fmt(t.w), p: fmt(t.p) }) })));
  return out;
}
function baUnlocksAllHTML(players) {
  const rows = players.map((p) => {
    const phones = baPhones(p.key);
    if (!phones.length) return null;
    const best = phones.reduce((a, b) => (b.won > a.won ? b : a));
    const { have, next } = baUnlockInfo(best.won);
    return { p, won: best.won, have, next, n: phones.length };
  }).filter(Boolean).sort((a, b) => b.won - a.won || a.p.name.localeCompare(b.p.name));
  if (!rows.length) return '';
  return gh(tx('adm_ba_unlocked', 'Monsters unlocked'), rows.length) + grp(rows.map((r) => row({ icon: whoHTML(r.p.emoji), title: r.p.name,
    value: `${r.have.length} / ${BA_MONSTERS.length}`,
    sub: tx('adm_ba_wins', '{w} wins', { w: fmt(r.won) }) + (r.n > 1 ? ` · ${tx('adm_ba_best_phone', 'best phone')}` : ''),
    sub2: r.next ? tx('adm_ba_next_short', 'Next: {m} at {n}', { m: r.next.name, n: r.next.unlock }) : tx('adm_ba_all', 'Every monster unlocked'),
    go: () => push({ k: 'gplayer', sid: 'battlearena', key: r.p.key }) })));
}
/** A play-log entry's private Battle Arena data, or null. */
function baX(e) {
  let x = e && e.x;
  if (typeof x === 'string') { try { x = JSON.parse(x); } catch { return null; } }
  return x && typeof x === 'object' && (x.team || x.game || x.sides) ? x : null;
}
const baMins = (ms) => { const s = Math.round((+ms || 0) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function baResult(x) {
  if (x.via) return x.win == null ? tx('adm_ba_unfinished', 'Not finished') : tx('adm_ba_over', 'Over');
  return x.win === 0 ? tx('adm_won_w', 'won') : x.win === 1 ? tx('adm_lost_w', 'lost') : tx('adm_ba_quit', 'quit');
}
function baPlayLine(x) {
  const level = x.via ? tx('adm_ba_online', 'Online') : diffLabel(x.diff || '');
  const teams = x.team ? `${baNames(x.team)} vs ${baNames(x.foe)}`
    : x.game ? `${x.game.a || '?'} (${baNames(x.game.ta)}) vs ${x.game.b || '?'} (${baNames(x.game.tb)})`
    : x.live ? `${baNames(x.live.seat === 1 ? x.live.b : x.live.a)} vs ${x.live.them || '?'} (${baNames(x.live.seat === 1 ? x.live.a : x.live.b)})` : '';
  return [level, teams].filter(Boolean).join(' · ');
}
function baPlayLine2(x) {
  const sd = Array.isArray(x.sides) ? x.sides : [];
  const hp = sd.length === 2 ? `HP ${fmt(obj(sd[0]).hp)}-${fmt(obj(sd[1]).hp)}` : '';
  return [baResult(x), x.via ? '' : (x.first === 0 ? tx('adm_ba_first', 'went first') : tx('adm_ba_second', 'went second')), hp,
    tx('adm_ba_moves', '{n} moves', { n: fmt(x.n) }), baMins(x.ms)].filter(Boolean).join(' · ');
}
let _baEngine = null;   // the game's engine, loaded the first time a match page opens
function baEngine() {
  if (_baEngine === null) {
    _baEngine = 'loading';
    import('../battle-arena/js/engine.js').then((E) => { _baEngine = E; render(); }).catch((err) => { console.error('[admin] battle arena engine', err); _baEngine = 'error'; render(); });
  }
  return _baEngine && typeof _baEngine === 'object' ? _baEngine : null;
}
/** Replays a vs-computer match from its seed, teams and moves: per side totals, turn by turn, think times. null = cannot. */
function baReplay(E, x) {
  if (x.via || x.seed == null || !Array.isArray(x.team) || !Array.isArray(x.foe) || !Array.isArray(x.mv) || !x.mv.length) return null;
  let s = E.newMatch({ seed: x.seed, teams: [x.team, x.foe], first: x.first === 1 ? 1 : 0, rv: x.rv || 1 });
  const side = () => ({ specials: {}, evolved: [], extras: 0, dealt: 0, healed: 0, shield: 0, bombs: 0, gems: {}, moves: 0, times: [] });
  const tot = [side(), side()];
  const turns = [];
  let cur = null, lastT = 0, ok = true;
  for (const m of x.mv) {
    const [who, k, a, b, , t] = m;
    if (!cur || cur.side !== who) { cur = { side: who, moves: 0, dealt: 0, specials: [], evolved: [], extra: 0, bombs: 0 }; turns.push(cur); }
    const move = k === 's' ? { type: 'swap', a, b } : k === 'e' ? { type: 'evolve', mon: a } : k === 'a' ? { type: 'aim', q: a } : k === 'k' ? { type: 'pick', to: a } : k === 'b' ? { type: 'buy', item: a } : { type: 'pass' };   // a/k/b: rules v6
    const r = E.apply(s, { ...move, side: who });
    if (!r.ok) { ok = false; break; }
    const T = tot[who] || side();
    if (k === 's' || k === 'e' || k === 'p') { T.moves++; cur.moves++; }
    if (t != null) { T.times.push(Math.max(0, (+t || 0) - lastT)); lastT = +t || 0; }
    for (const e of r.events) {
      if (e.t === 'special') { const nm = baName(e.id, e.evo); tot[e.side].specials[nm] = (tot[e.side].specials[nm] || 0) + 1; if (e.side === cur.side) cur.specials.push(nm); }
      else if (e.t === 'evolve') { tot[e.side].evolved.push(baName(e.id)); if (e.side === cur.side) cur.evolved.push(baName(e.id)); }
      else if (e.t === 'extra') { tot[e.side].extras++; if (e.side === cur.side) cur.extra++; }
      else if (e.t === 'damage') { const by = 1 - e.side; tot[by].dealt += e.n | 0; if (by === cur.side) cur.dealt += e.n | 0; }
      else if (e.t === 'heal') tot[e.side].healed += e.n | 0;
      else if (e.t === 'shield') tot[e.side].shield += e.n | 0;
      else if (e.t === 'bomb' && e.boom === undefined) { tot[cur.side].bombs++; cur.bombs++; }
      else if (e.t === 'energy' && e.k) { tot[e.side].gems[e.k] = (tot[e.side].gems[e.k] || 0) + (e.gained | 0); }
    }
    s = r.state;
  }
  const sd = Array.isArray(x.sides) ? x.sides : [];
  const matches = ok && sd.length === 2 && s.sides[0].hp === (obj(sd[0]).hp | 0) && s.sides[1].hp === (obj(sd[1]).hp | 0);
  return { ok, matches, tot, turns, complete: !x.res };
}
const baMedian = (a) => { if (!a.length) return 0; const b = a.slice().sort((p, q) => p - q); return b[Math.floor(b.length / 2)]; };
function baPlayPage(code, id, key) {
  const title = tx('adm_ba_match', 'Match');
  const got = _plays.get(code);
  const e = Array.isArray(got) ? got.find((r) => r.id === id) : null;
  const x = baX(e);
  if (!x) return { title, body: waitBody() };
  const p = key ? personByKey(key) : null;
  const me = (p && p.name) || tx('adm_ba_player', 'Player');
  const them = x.via ? tx('adm_ba_them', 'Opponent') : tx('adm_ba_computer', 'Computer');
  let body = grp([
    row({ title: tx('adm_ba_when', 'When'), value: when(+e.t) }),
    row({ title: tx('adm_ba_level', 'Level'), value: x.via ? tx('adm_ba_online', 'Online') : diffLabel(x.diff || '') }),
    row({ title: tx('adm_ba_result', 'Result'), value: baResult(x) }),
    ...(x.via ? [] : [row({ title: tx('adm_ba_opened', 'Went'), value: x.first === 0 ? tx('adm_ba_first', 'went first') : tx('adm_ba_second', 'went second') })]),
    row({ title: tx('adm_ba_time', 'Play time'), value: baMins(x.ms) }),
    row({ title: tx('adm_ba_moves_t', 'Moves'), value: `${fmt(x.n)} · ${tx('adm_ba_turns', '{n} turns', { n: fmt(x.turns) })}` }),
    ...(x.rz ? [row({ title: tx('adm_ba_resumed', 'Closed and resumed'), value: fmt(x.rz) })] : []),
    ...(x.tut ? [row({ title: tx('adm_ba_tutorial', 'First-match tutorial'), value: tx('adm_yes', 'Yes') })] : []),
  ], true);
  const sd = Array.isArray(x.sides) ? x.sides : [];
  const teamRows = (q, ids) => (obj(q).mons || []).map(([mid, evo, energy]) => row({ title: baName(mid, !!evo), value: `${fmt(energy)} / ${fmt(baCost(mid, x.rv || 1))}`, sub: evo ? tx('adm_ba_evolved', 'Evolved') : '' }));
  if (sd.length === 2) {
    body += gh(me, `HP ${fmt(sd[0].hp)}`) + grp([...teamRows(sd[0]), row({ title: tx('adm_ba_berries', 'Berries'), value: fmt(sd[0].berries) })]);
    body += gh(them, `HP ${fmt(sd[1].hp)}`) + grp([...teamRows(sd[1]), row({ title: tx('adm_ba_berries', 'Berries'), value: fmt(sd[1].berries) })]);
  }
  const E = baEngine();
  if (!x.via) {
    if (!E) body += _baEngine === 'error' ? '' : waitBody();
    else {
      const R = baReplay(E, x);
      if (!R) body += `<p class="adm-empty">${esc(tx('adm_ba_noreplay', 'This match was resumed on an older build: only the moves after the resume were logged.'))}</p>`;
      else {
        const sideRows = (T) => [
          row({ title: tx('adm_ba_dealt', 'Damage dealt'), value: fmt(T.dealt) }),
          row({ cls: 'wrap', title: tx('adm_ba_specials', 'Specials'), value: fmt(Object.values(T.specials).reduce((a, b) => a + b, 0)), sub: Object.entries(T.specials).map(([n, c]) => `${n} ×${c}`).join(', ') }),
          ...(T.evolved.length ? [row({ title: tx('adm_ba_evolves', 'Evolved'), value: T.evolved.join(', ') })] : []),
          row({ title: tx('adm_ba_extras', 'Extra moves'), value: fmt(T.extras) }),
          ...(T.healed ? [row({ title: tx('adm_ba_healed', 'Healed'), value: fmt(T.healed) })] : []),
          ...(T.shield ? [row({ title: tx('adm_ba_shield', 'Shield'), value: fmt(T.shield) })] : []),
          ...(T.bombs ? [row({ title: tx('adm_ba_bombs', 'Bombs set off'), value: fmt(T.bombs) })] : []),
          row({ title: tx('adm_ba_gems', 'Energy collected'), value: fmt(Object.values(T.gems).reduce((a, b) => a + b, 0)), sub: Object.entries(T.gems).map(([k, n]) => `${k} ${n}`).join(', ') }),
        ];
        const T0 = R.tot[0];
        body += gh(tx('adm_ba_how', 'How {name} played', { name: me }))
          + grp([...sideRows(T0), row({ cls: 'wrap', title: tx('adm_ba_think', 'Time per move'), value: `${(baMedian(T0.times) / 1000).toFixed(1)} s`, sub: tx('adm_ba_think_sub', 'Typical of {n} moves. Slowest {s} s. Includes the animations.', { n: fmt(T0.times.length), s: (Math.max(0, ...T0.times) / 1000).toFixed(1) }) })]);
        body += gh(tx('adm_ba_how', 'How {name} played', { name: them })) + grp(sideRows(R.tot[1]));
        body += gh(tx('adm_ba_turnby', 'Turn by turn'), R.turns.length) + grp(R.turns.map((tn, i) => row({ cls: 'wrap',
          title: `${i + 1}. ${tn.side === 0 ? me : them}`,
          value: tn.dealt ? `-${fmt(tn.dealt)}` : '',
          sub: [tx('adm_ba_moves', '{n} moves', { n: fmt(tn.moves) }), ...tn.specials.map((n) => `${n} ${tx('adm_ba_special_w', 'special')}`), ...tn.evolved.map((n) => `${tx('adm_ba_evolved', 'Evolved')} ${n}`), ...(tn.extra ? [tx('adm_ba_extra_w', 'extra move')] : []), ...(tn.bombs ? [tx('adm_ba_bomb_w', 'bomb')] : [])].join(' · ') })));
        body += `<p class="adm-empty">${esc(R.matches ? tx('adm_ba_replay_ok', 'Replayed from the logged moves: the final HP matches.') : tx('adm_ba_replay_off', 'Replayed from the logged moves: the final HP does NOT match the recorded result.'))}</p>`;
      }
    }
  }
  return { title, body };
}

// --- People -------------------------------------------------------------------------------------------

/** Player code -> the newest play on any of its devices (`players/<id>/activity`, each game's `last`). */
function lastPlayByCode() {
  const out = new Map();
  for (const rec of Object.values(_players || {})) {
    const code = String(obj(obj(rec).profile).playerId || '').trim().toUpperCase();
    if (!code) continue;
    let last = 0;
    for (const g of Object.values(obj(obj(rec).activity))) last = Math.max(last, +obj(g).last || 0);
    if (last > (out.get(code) || 0)) out.set(code, last);
  }
  return out;
}
const ACTIVE_MS = 30 * 24 * 3600 * 1000;
function peopleTab() {
  const title = tx('adm_tab_people', 'People');
  if (loading()) return { title, body: waitBody() };
  const all = codedPeople();   // A-Z
  const lastBy = lastPlayByCode();
  const since = Date.now() - ACTIVE_MS;
  const people = _peopleAll ? all : all.filter((p) => (lastBy.get((p.playerId || '').trim().toUpperCase()) || 0) >= since);
  const flip = `<button type="button" class="adm-ga" ${act(() => { _peopleAll = !_peopleAll; render(); })}>${esc(_peopleAll ? tx('adm_last_30', 'Last 30 days') : tx('adm_all', 'All'))}</button>`;
  return { title, body: `<label class="adm-search" data-filter="#adm-people">${I.search}<input type="search" placeholder="${esc(tx('adm_search_people', 'Name or code'))}" aria-label="${esc(tx('adm_search_people', 'Name or code'))}"></label>`
    + grp([more(tx('adm_online_pairs', 'Online pairs'), () => push({ k: 'pairs' }))])
    + gh(_peopleAll ? tx('adm_everyone', 'Everyone') : tx('adm_last_30', 'Last 30 days'), people.length, flip)
    + `<div class="adm-grp" id="adm-people">${people.map((p) => row({ icon: whoHTML(p.emoji), title: (p.name), acts: [`<span class="adm-code">${esc(p.playerId)}</span>`],
      q: `${p.name} ${p.playerId}`, go: () => push({ k: 'person', key: p.key }) })).join('')}</div>` };
}

// --- Online pairs (2026-11-02, js/integrity.js onlinePairs / pairAlerts) --------------------------------
// Every pair of player codes who played each other online: record each way, games, last played (Eastern),
// most lopsided first; a pair with an alert is marked. Read only: the challenge indexes and usernames/ are
// read on first open (a few KB each); players/ is the page's own read.
async function readPairSrc() {
  _pairSrc = 'loading';
  const nodes = Object.keys(PAIR_NODES);
  const r = await readNodes([...nodes.map((n) => `${n}/index`), 'usernames']);
  _pairSrc = { indexes: Object.fromEntries(nodes.map((n) => [n, r[`${n}/index`] || {}])), usernames: r.usernames || {} };
  render();
}
function pairData() {
  if (!_pairSrc || _pairSrc === 'loading') return null;
  const codes = pairCodes(_players || {}, _pairSrc.usernames);
  const pairs = onlinePairs(_players || {}, _pairSrc.indexes, _pairSrc.usernames, codes);
  const alerts = {};   // pair key -> [{ rule, v, lim }]: the server's stored alerts (it judges every hour; the rules are private)
  for (const [key, byRule] of Object.entries(obj(_integ.alerts))) {
    if (!String(key).startsWith('pair~') || isClearedPair(key)) continue;
    for (const [rk, a] of Object.entries(obj(byRule))) (alerts[key.slice(5)] || (alerts[key.slice(5)] = [])).push({ rule: rk.split('~')[0], v: obj(a).v, lim: obj(a).lim });
  }
  // Alerts first, then most lopsided: the winning margin as a share of the games, scaled down for few games.
  const tilt = (p) => (p.games ? Math.abs(p.wa - p.wb) / p.games * (_pairTilt ? Math.min(1, p.games / _pairTilt) : 1) : 0);
  pairs.sort((x, y) => (+!!alerts[y.key] - +!!alerts[x.key]) || (tilt(y) - tilt(x)) || (y.games - x.games));
  return { codes, pairs, alerts };
}
const easternWhen = (ms) => { try { return new Date(ms).toLocaleString(locale(), { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }); } catch { return ''; } };
const rec3 = (w, l, d) => `${w}-${l}${d ? `-${d}` : ''}`;
function pairsPage() {
  const title = tx('adm_online_pairs', 'Online pairs');
  if (loading()) return { title, body: waitBody() };
  if (!_pairSrc) { readPairSrc(); return { title, body: waitBody() }; }
  const d = pairData();
  if (!d) return { title, body: waitBody() };
  if (!d.pairs.length) return { title, body: `<p class="adm-empty">${esc(tx('adm_no_pairs', 'No online games yet.'))}</p>` };
  const nm = (c) => (d.codes[c] || {}).name || tx('anon_player', 'Player');
  return { title, body: gh(tx('adm_pairs', 'Pairs'), d.pairs.length) + grp(d.pairs.map((p) => {
    const flagged = !!d.alerts[p.key];
    return row({
      title: `${nm(p.a)} · ${nm(p.b)}`,
      sub: [tx('adm_n_online', '{n} played', { n: p.games }), p.last ? easternWhen(p.last) : ''].filter(Boolean).join(' · '),
      value: `${flagged ? '⚠ ' : ''}${rec3(p.wa, p.wb, p.d)}`, vcls: flagged ? 'x' : '',
      go: () => push({ k: 'pair', key: p.key }),
    });
  }), true) };
}
function pairPage(key) {
  if (!_pairSrc && !loading()) readPairSrc();
  const d = pairData();
  const p = d && d.pairs.find((x) => x.key === key);
  if (!p) return { title: tx('adm_online_pairs', 'Online pairs'), body: waitBody() };
  const nm = (c) => (d.codes[c] || {}).name || tx('anon_player', 'Player');
  const list = d.alerts[key] || [];
  let body = list.length ? gh(tx('adm_alerts', 'Alerts'), list.length) + grp(list.map((h) => row({ title: hitText(h), cls: 'wrap' })), true) : '';
  body += gh(`${nm(p.a)} - ${nm(p.b)}`, rec3(p.wa, p.wb, p.d))
    + grp(Object.entries(p.byGame).sort((x, y) => (y[1].wa + y[1].wb + y[1].d) - (x[1].wa + x[1].wb + x[1].d))
      .map(([gid, g]) => row({ title: titleOfStats(gid), value: rec3(g.wa, g.wb, g.d) })), !list.length);
  const facts = [
    p.last ? row({ title: tx('adm_last_played', 'Last played'), value: easternWhen(p.last) }) : '',
    p.ra || p.rb ? row({ title: tx('adm_resigned', 'Resigned'), value: `${p.ra}-${p.rb}` }) : '',
  ].filter(Boolean);
  if (facts.length) body += grp(facts);
  return { title: `${nm(p.a)} · ${nm(p.b)}`, body };
}

function personPage(cfg, key) {
  const p = personByKey(key);
  if (!p) return { title: '', body: waitBody() };
  const code = (p.playerId || '').toUpperCase();
  const online = code ? resolveOnlineAllowed(cfg, code) : false;
  const hidden = GAMES.filter((g) => !isLiveGame(cfg, g));
  const tests = code ? hidden.filter((g) => resolveGameAllowed(cfg, g.id, code)).map((g) => titleText(g)) : [];
  const hero = `<div class="adm-hero"><div class="adm-av">${esc(p.emoji || '🙂')}</div><h1 class="adm-hn">${esc(p.name)}</h1>
    <div class="adm-hs">${code ? `<code>${esc(code)}</code> · ` : ''}${esc(p.devices === 1 ? tx('adm_1_device', '1 device') : tx('adm_n_devices', '{n} devices', { n: p.devices }))}${p.updatedAt ? ` · ${esc(seen(p.updatedAt))}` : ''}</div></div>`;
  let body = grp([
    ...(code ? [row({ title: (tx('adm_plays_online', 'Plays online')),
      acts: [`<button type="button" class="adm-sw" aria-pressed="${online}" aria-label="${esc(tx('adm_plays_online', 'Plays online'))}" ${act(() => save(() => setOnlineAllowed(code, !online)))}></button>`] })] : []),
    // Watch closely (2026-11-25): a push when this code opens on a new device, in a tab or on a computer, or changes account.
    ...(code ? [(() => { const on = resolveWatch(cfg, code); return row({ title: tx('adm_watch', 'Watch closely'),
      acts: [`<button type="button" class="adm-sw" aria-pressed="${on}" aria-label="${esc(tx('adm_watch', 'Watch closely'))}" ${act(() => save(() => setWatch(code, !on)))}></button>`] }); })()] : []),
    // Allow / Deny sign in (2026-11-15): a new phone joining this code waits for Allow. NOT cleared for players.
    ...(code ? [(() => { const on = resolveSigninAsk(cfg, code); return row({ title: tx('adm_signin_ask', 'Ask to sign in'),
      acts: [`<button type="button" class="adm-sw" aria-pressed="${on}" aria-label="${esc(tx('adm_signin_ask', 'Ask to sign in'))}" ${act(() => save(() => setSigninAsk(code, !on)))}></button>`] }); })()] : []),
    ...(code && hidden.length ? [row({ title: (tx('adm_tester_for', 'Tester for')), value: tests.length ? tests.join(', ') : tx('adm_none', 'None'), go: () => push({ k: 'testerfor', key }) })] : []),
  ], true);
  // Every name this person has used, and every other account on the same phones or computers (2026-11-24,
  // Matt: "just because he deleted it doesn't mean it should be deleted from anything i see"; js/name-history.js).
  loadNames();
  if (_names && _names !== 'loading') {
    const recIds = idsOf(key);
    const codes = [...new Set(recIds.map((id) => (((_players[id] || {}).profile || {}).playerId || '').toUpperCase()).filter(Boolean))];
    const nh = personNames({ players: _players, recIds, codes, usernames: _names.usernames, nameLog: _names.nameLog });
    const srcWord = (x) => ({ profile: tx('adm_nm_profile', 'on a device'), reserved: tx('adm_nm_reserved', 'reserved'), changed: tx('adm_nm_changed', 'renamed'), archived: tx('adm_nm_archived', 'archived') })[x] || x;
    body += gh(tx('adm_names', 'Names'), nh.names.length) + grp(nh.names.map((n) => row({ title: n.name, sub: `${n.srcs.map(srcWord).join(', ')}${n.at ? ` · ${shortDate(n.at)}` : ''}` })));
    if (nh.others.length) {
      body += gh(tx('adm_other_accounts', 'Other accounts on the same devices'), nh.others.length) + grp(nh.others.map((o) => {
        const g = (_agg || []).find((x) => (x.playerId || '').toUpperCase() === o.code);
        return row({ title: o.names.map((n) => n.name).join(', ') || o.code, sub: `${o.code} · ${fmt(o.plays)} ${tx('adm_plays_lc', 'plays')}${o.seen ? ` · ${shortDate(o.seen)}` : ''}`,
          ...(g ? { go: () => push({ k: 'person', key: g.key }) } : {}) });
      }));
    }
  }
  if (code) body += opensHTML(code);   // every app open, per device (2026-11-25)
  if (code) body += addrsHTML(code);   // internet addresses + other accounts on them (2026-11-25)
  const voids = voidsOf(cfg, key);
  const vk = Object.keys(voids);
  if (vk.length) {
    body += gh(tx('adm_voided', 'Voided'), vk.length) + grp(vk.map((sid) => row({ title: (titleOfStats(sid)), value: voids[sid].label, vcls: 'x', go: () => push({ k: 'gplayer', sid, key }) })));
  }
  const played = gamesPlayed(p);
  if (played.length) {
    body += gh(tx('adm_most_played', 'Most played'), (played.length === 1 ? tx('adm_1_game', '1 game') : tx('adm_n_games', '{n} games', { n: played.length })))
      + grp(played.slice(0, 5).map((sid) => row({ title: (titleOfStats(sid)), value: fmt(playsIn(p, sid)), go: () => push({ k: 'gplayer', sid, key }) }))
        .concat(played.length > 5 ? [more(tx('adm_all_games', 'All {n} games', { n: played.length }), () => push({ k: 'allgames', key }))] : []));
  }
  return { title: p.name, hero, body };
}
function testerForPage(cfg, key) {
  const p = personByKey(key);
  const code = p ? (p.playerId || '').toUpperCase() : '';
  const hidden = GAMES.filter((g) => !isLiveGame(cfg, g)).sort((a, b) => titleText(a).localeCompare(titleText(b)));
  return { title: tx('adm_tester_for', 'Tester for'), body: grp(hidden.map((g) => {
    const on = resolveGameAllowed(cfg, g.id, code);
    return row({ title: titleText(g), check: on, tap: () => save(() => setGameAllowed(g.id, code, !on)) });
  }), true) };
}
function allGamesPage(cfg, key) {
  const p = personByKey(key);
  if (!p) return { title: '', body: waitBody() };
  const played = gamesPlayed(p);
  return { title: tx('adm_all_games', 'All {n} games', { n: played.length }), body: grp(played.map((sid) => row({ title: (titleOfStats(sid)), value: fmt(playsIn(p, sid)), go: () => push({ k: 'gplayer', sid, key }) })), true) };
}

// --- Sent ---------------------------------------------------------------------------------------------

/** Per announcement, per PERSON: has any of their devices dismissed it. A phone that has not reported
 *  folds into Not yet (it shows up once that phone next opens the app). */
function annPeople() {
  const all = _players || {};
  const people = new Map();
  for (const id of Object.keys(all)) {
    const rec = all[id] || {};
    const prof = rec.profile || {};
    if (isHiddenDeviceId(id) || isHiddenName(prof.name)) continue;
    const key = _ident.keyFor(prof, id);
    if (!people.has(key)) people.set(key, { name: '', emoji: '', seen: new Set() });
    const p = people.get(key);
    if ((prof.name || '').trim() && !p.name) { p.name = prof.name.trim(); p.emoji = prof.emoji || ''; }
    const ann = rec.announce;
    if (ann && Array.isArray(ann.seen)) for (const s of ann.seen) p.seen.add(s);
  }
  return [...people.values()].sort((a, b) => (a.name || '￿').localeCompare(b.name || '￿'));
}
/** The "New game" bubble (js/new-dock-log.js, players/<id>/newDock), per PERSON: every device's report for game
 *  `id` merged (mergeNewDock). Who saw it, when, and what they did (2026-11-13, Matt: "WHY would you make it so we
 *  can't determine if someone has seen it?"). Bubble shows before the reports existed (before v1548) were never kept. */
function ndPeople(id) {
  const all = _players || {};
  const people = new Map();
  for (const did of Object.keys(all)) {
    const rec = all[did] || {};
    const prof = rec.profile || {};
    if (isHiddenDeviceId(did) || isHiddenName(prof.name)) continue;
    const key = _ident.keyFor(prof, did);
    if (!people.has(key)) people.set(key, { name: '', emoji: '', reps: [] });
    const p = people.get(key);
    if ((prof.name || '').trim() && !p.name) { p.name = prof.name.trim(); p.emoji = prof.emoji || ''; }
    if (rec.newDock) p.reps.push(rec.newDock);
  }
  return [...people.values()].map((p) => ({ ...p, m: mergeNewDock(p.reps, id) }))
    .sort((a, b) => (a.name || '￿').localeCompare(b.name || '￿'));
}
/** Game ids any report names (newest first-shown first). */
function ndGames() {
  const first = new Map();
  for (const rec of Object.values(_players || {})) {
    const nd = (rec && rec.newDock) || {};
    for (const k of ['shown', 'tapped', 'closed', 'opened', 'done']) for (const [id, at] of Object.entries(nd[k] || {})) {
      if (!first.has(id) || (+at && +at < first.get(id))) first.set(id, +at || 0);
    }
  }
  return [...first.keys()];
}
const ndSeen = (m) => !!(m.shown || m.tapped || m.closed || m.opened || m.done);
function ndTitle(id) {
  const g = GAMES.find((x) => x.id === id);
  const t0 = g && g.title;
  return (t0 && typeof t0 === 'object' ? (t0[getLang()] || t0.en) : t0) || id;
}
function ndPage(id) {
  const title = tx('adm_nd_title', 'New game bubble: {g}', { g: ndTitle(id) });
  if (loading()) return { title, body: waitBody() };
  const people = ndPeople(id);
  // Line 1: what they did with it; line 2: when it was first on their screen (and how many times).
  const did = (m) => (m.tapped ? tx('adm_nd_tapped', 'Tapped {when}', { when: when(m.tapped) })
    : m.closed ? tx('adm_nd_closed', 'Closed {when}', { when: when(m.closed) })
      : m.opened ? tx('adm_nd_opened', 'Opened the game {when}', { when: when(m.opened) })
        : m.done ? tx('adm_nd_done', 'Done {when}', { when: when(m.done) }) : '');
  const saw = (m) => (m.shown ? tx('adm_nd_shown', 'Seen {when}', { when: when(m.shown) }) + (m.n > 1 ? ` (${m.n}x)` : '') : '');
  const yes = people.filter((p) => ndSeen(p.m)), no = people.filter((p) => !ndSeen(p.m));
  const list = (l, v) => l.map((p) => row({ icon: whoHTML(p.emoji), title: (p.name || tx('adm_sc_unnamed', 'Unnamed player')), ...v(p) }));
  return { title, body: gh(tx('adm_ann_seen', 'Seen it'), yes.length) + (yes.length ? grp(list(yes, (p) => (did(p.m) ? { sub: did(p.m), sub2: saw(p.m) } : { sub: saw(p.m) })), true) : `<p class="adm-empty">${esc(tx('adm_ann_nobody', 'Nobody yet.'))}</p>`)
    + (no.length ? gh(tx('adm_ann_notyet', 'Not yet'), no.length) + grp(list(no, () => ({}))) : '') };
}
function sentTab() {
  const title = tx('adm_tab_sent', 'Sent');
  if (loading()) return { title, body: waitBody() };
  const people = annPeople();
  const lang = getLang();
  const anns = ANNOUNCEMENTS.map((a) => row({ title: (textFor(a.title, lang) || a.id),
    value: tx('adm_n_of', '{n} of {all}', { n: people.filter((p) => p.seen.has(a.id)).length, all: people.length }), go: () => push({ k: 'ann', id: a.id }) }));
  const msgs = HUB_MESSAGES.slice().sort((a, b) => b.atMs - a.atMs).map((m) => row({ title: (hubText(m, lang)),
    value: tx('adm_n_of', '{n} of {all}', { n: (m.to || []).filter((c) => readStatusFor(_players, m.id, c).read).length, all: (m.to || []).length }),
    go: () => push({ k: 'hm', id: m.id }) }));
  const nds = ndGames().map((id) => {
    const ppl = ndPeople(id);
    return row({ title: ndTitle(id), value: tx('adm_n_of', '{n} of {all}', { n: ppl.filter((p) => ndSeen(p.m)).length, all: ppl.length }), go: () => push({ k: 'nd', id }) });
  });
  return { title, body: (nds.length ? gh(tx('adm_nd_head', 'New game bubble · seen')) + grp(nds) : '')
    + (anns.length ? gh(tx('adm_popups_seen', 'Popups · seen')) + grp(anns) : '')
    + (msgs.length ? gh(tx('adm_hubmsgs_read', 'Game Hub messages · read')) + grp(msgs) : '') };
}
function annPage(id) {
  const a = ANNOUNCEMENTS.find((x) => x.id === id);
  const title = a ? (textFor(a.title, getLang()) || a.id) : id;
  if (loading()) return { title, body: waitBody() };
  const people = annPeople();
  const yes = people.filter((p) => p.seen.has(id)), no = people.filter((p) => !p.seen.has(id));
  const list = (l) => l.map((p) => row({ icon: whoHTML(p.emoji), title: (p.name || tx('adm_sc_unnamed', 'Unnamed player')) }));
  return { title, body: gh(tx('adm_ann_seen', 'Seen it'), yes.length) + (yes.length ? grp(list(yes)) : `<p class="adm-empty">${esc(tx('adm_ann_nobody', 'Nobody yet.'))}</p>`)
    + (no.length ? gh(tx('adm_ann_notyet', 'Not yet'), no.length) + grp(list(no)) : '') };
}
function hmPage(id) {
  const m = HUB_MESSAGES.find((x) => x.id === id);
  if (!m) return { title: id, body: '' };
  const codes = codesSeen();
  return { title: hubText(m, getLang()), body: grp((m.to || []).map((c) => {
    const st = readStatusFor(_players, m.id, c);
    const p = codes.get(String(c).toUpperCase()) || { name: c, emoji: '' };
    return row({ icon: whoHTML(p.emoji), title: (p.name), value: !st.read ? tx('adm_ann_notyet', 'Not yet') : st.at ? tx('adm_hm_read', 'Read {when}', { when: when(st.at) }) : tx('adm_hm_read_any', 'Read') });
  }), true) };
}

// --- sheets: this phone, and the tester picker ---------------------------------------------------------

const ANNOUNCE_KEY = 'gamehub.announce.v1';
const DEV_SYNC_OK = 'gamehub.devAllowSync.v1';
function devWritesOn() { try { return localStorage.getItem(DEV_SYNC_OK) === '1'; } catch { return false; } }
function isDevOrigin() {
  try {
    const h = String(location.hostname || '').toLowerCase();
    return h === 'localhost' || h === '0.0.0.0' || h === '127.0.0.1' || h === '::1' || h === '[::1]' || h.endsWith('.localhost');
  } catch { return false; }
}

function renderSheet(cfg) {
  const close = act(() => { _sheet = null; render(); });
  if (_sheet.k === 'pick') {
    const g = hubGame(_sheet.hub);
    const course = _sheet.course || null;
    const people = codedPeople();
    const rows = people.map((p) => {
      const on = course ? resolveCourseAllowed(cfg, course, p.playerId) : resolveGameAllowed(cfg, g.id, p.playerId);
      return row({ icon: whoHTML(p.emoji), title: p.name, check: on, q: `${p.name} ${p.playerId}`,
        tap: () => save(() => (course ? setCourseAllowed(course, p.playerId, !on) : setGameAllowed(g.id, p.playerId, !on))) });
    });
    return `<div class="adm-dim" ${close}></div><div class="adm-sheet tall" role="dialog" aria-label="${esc(tx('adm_add_testers', 'Add testers'))}">
      <div class="adm-sh"><span style="width:44px"></span><b>${esc(tx('adm_add_testers', 'Add testers'))}</b><button type="button" ${close}>${esc(tx('adm_done', 'Done'))}</button></div>
      <div class="adm-sbody"><label class="adm-search" data-filter="#adm-pick">${I.search}<input type="search" placeholder="${esc(tx('adm_search', 'Search'))}" aria-label="${esc(tx('adm_search', 'Search'))}"></label>
      ${loading() ? waitBody() : `<div class="adm-grp" id="adm-pick">${rows.join('')}</div>`}</div></div>`;
  }
  let id = '';
  try { id = statsId() || ''; } catch { id = ''; }
  const rows = [
    row({ title: tx('adm_inbox', 'Bug reports'), go: async () => {
      try { const m = await import('./bug-report-ui.js'); closeAdmin(); await m.openBugInbox(); } catch (err) { toast(String((err && err.message) || err), true); }
    } }),
    link(tx('adm_update', 'Check for update'), async () => {
      toast(tx('adm_updating', 'Checking...'));
      try { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map((r) => r.update())); location.reload(); }
      catch (err) { toast(String((err && err.message) || err), true); }
    }),
    link(tx('adm_popups_again', 'Show popups again'), () => {
      try { localStorage.removeItem(ANNOUNCE_KEY); toast(tx('adm_announce_done', 'Announcements will show again on this device.')); } catch (err) { toast(String(err), true); }
    }),
    link(tx('adm_copy_id', 'Copy device id'), async () => {
      try { await navigator.clipboard.writeText(id); toast(tx('adm_copied', 'Copied.')); } catch { toast(id); }
    }, [`<span class="adm-code">${esc(id ? id.slice(0, 8) + '…' : '?')}</span>`]),
  ];
  // READER KEY FOR CLAUDE (2026-10-30, Matt: "set up the read-only list"): a separate sign-in that may
  // READ the admin-only logs (play log, flags, alerts) and change nothing (database.rules.json readers/).
  // The key is copied for Matt to put in the session environment as GAMEHUB_READER (tools/reader-auth.mjs).
  rows.push(link(tx('adm_reader_key', 'Reader key for Claude'), () => makeReaderKey()));
  // DESKTOP VIEW (2026-11-23, Matt: "view desktop mode while on mobile"; js/desk-preview.js): this phone shows the launcher
  // as a computer does, zoomed out. Turning it on closes this page so the launcher shows; "Phone view" on the launcher ends it.
  { const dv = deskPreviewOn();
    rows.push(row({ title: tx('adm_desk_view', 'Desktop view'),
      acts: [`<button type="button" class="adm-sw" aria-pressed="${dv}" aria-label="${esc(tx('adm_desk_view', 'Desktop view'))}" ${act(() => {
        if (!dv) closeAdmin();
        setDeskPreview(!dv);
        if (dv) { render(); return; }
        // Opened from the profile page: go to the launcher, where Desktop view shows.
        // After closeAdmin()'s history unwind has settled, or the unwind cancels the navigation.
        try { if (/\/profile\/?(index\.html)?$/.test(location.pathname)) { const to = new URL('../', location.href).href; setTimeout(() => location.assign(to), 400); } } catch { /* stays */ }
      })}></button>`] })); }
  if (isDevOrigin()) {
    rows.push(link(devWritesOn() ? tx('adm_devwrites_off', 'Block writes from this dev server') : tx('adm_devwrites_on', 'Allow writes from this dev server'), () => {
      try { if (devWritesOn()) localStorage.removeItem(DEV_SYNC_OK); else localStorage.setItem(DEV_SYNC_OK, '1'); render(); } catch (err) { toast(String(err), true); }
    }));
  }
  return `<div class="adm-dim" ${close}></div><div class="adm-sheet" role="dialog" aria-label="${esc(tx('adm_this_phone', 'This phone'))}">
    <div class="adm-sh"><b>${esc(tx('adm_this_phone', 'This phone'))}</b><button type="button" ${close}>${esc(tx('adm_done', 'Done'))}</button></div>
    <div class="adm-sbody">${grp(rows)}</div></div>`;
}

/** Create one reader: a new anonymous account (not this phone's), put on readers/ by this admin phone,
 *  verified by re-read, then its key copied. Nothing else is written; the reader can only read. */
async function makeReaderKey() {
  try {
    const { writesAllowed } = await import('./stats-net.js');
    if (!writesAllowed('reader key')) { toast(tx('adm_reader_blocked', 'Not from this device.'), true); return; }
    const { firebaseConfig } = await import('./firebase-config.js');
    const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${firebaseConfig.apiKey}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }),
    });
    const acct = await res.json();
    if (!res.ok || !acct.localId || !acct.refreshToken) throw new Error((acct.error && acct.error.message) || 'sign-up failed');
    const { getStatsApp } = await import('./firebase-boot.js');
    const boot = await getStatsApp();
    if (!boot) throw new Error('offline');
    const { db, api } = boot;
    const ref = api.ref(db, `readers/${acct.localId}`);
    await api.set(ref, { on: true, at: api.serverTimestamp(), by: String(statsId() || '') });
    const back = await api.get(ref);
    if (!back || !back.exists()) throw new Error('not saved');
    try { await navigator.clipboard.writeText(acct.refreshToken); toast(tx('adm_reader_copied', 'Key copied. Add it as GAMEHUB_READER.')); }
    catch { window.prompt(tx('adm_reader_copy', 'Copy this key, then add it as GAMEHUB_READER'), acct.refreshToken); }
  } catch (err) { console.error('[admin] reader key', err); toast(String((err && err.message) || err), true); }
}

export default { openAdmin };
